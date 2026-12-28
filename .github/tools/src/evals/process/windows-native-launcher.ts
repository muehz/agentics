import { spawn, type ChildProcess } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import {
  existsSync,
  lstatSync,
  realpathSync,
  statSync,
  watch,
  type FSWatcher,
} from "node:fs";
import { mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const defaultLauncherScript = fileURLToPath(
  new URL("./windows-launcher.ps1", import.meta.url),
);

/**
 * Self-contained C# 5.0 managed-process Job launcher compiled once per content
 * hash via the inbox .NET Framework 4.x `csc.exe`. Uses only `mscorlib` (no
 * `System.Web.Extensions`, no `System.dll`, no `Reflection.Emit`) so startup
 * avoids PowerShell and extra assembly loads while preserving the exact Job
 * Object and handshake contract of `windows-launcher.ps1`.
 */
const managedLauncherSource = String.raw`
using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

public static class AgenticsManagedLauncher {
  static readonly UTF8Encoding Utf8Strict = new UTF8Encoding(false, true);
  const uint FILE_NOTIFY_CHANGE_FILE_NAME = 0x00000001u;
  const uint WAIT_OBJECT_0 = 0x00000000u;
  const uint INFINITE = 0xFFFFFFFFu;

  [DllImport("kernel32.dll", ExactSpelling = true)]
  static extern uint GetCurrentProcessId();

  [DllImport("kernel32.dll", ExactSpelling = true)]
  [return: MarshalAs(UnmanagedType.Bool)]
  static extern bool QueryPerformanceCounter(out long lpPerformanceCount);

  [DllImport("kernel32.dll", ExactSpelling = true)]
  [return: MarshalAs(UnmanagedType.Bool)]
  static extern bool QueryPerformanceFrequency(out long lpFrequency);

  [DllImport("kernel32.dll", ExactSpelling = true, CharSet = CharSet.Unicode, SetLastError = true)]
  static extern IntPtr CreateJobObjectW(IntPtr lpJobAttributes, string lpName);

  [DllImport("kernel32.dll", ExactSpelling = true, SetLastError = true)]
  [return: MarshalAs(UnmanagedType.Bool)]
  static extern bool SetInformationJobObject(IntPtr hJob, int jobObjectInformationClass, IntPtr lpJobObjectInformation, uint cbJobObjectInformationLength);

  [DllImport("kernel32.dll", ExactSpelling = true, SetLastError = true)]
  [return: MarshalAs(UnmanagedType.Bool)]
  static extern bool AssignProcessToJobObject(IntPtr hJob, IntPtr hProcess);

  [DllImport("kernel32.dll", ExactSpelling = true, SetLastError = true)]
  [return: MarshalAs(UnmanagedType.Bool)]
  static extern bool GetHandleInformation(IntPtr hObject, out uint lpdwFlags);

  [DllImport("kernel32.dll", ExactSpelling = true, SetLastError = true)]
  [return: MarshalAs(UnmanagedType.Bool)]
  static extern bool GetProcessTimes(IntPtr hProcess, out long lpCreationTime, out long lpExitTime, out long lpKernelTime, out long lpUserTime);

  [DllImport("kernel32.dll", ExactSpelling = true, CharSet = CharSet.Unicode, SetLastError = true)]
  [return: MarshalAs(UnmanagedType.Bool)]
  static extern bool CreateProcessW(
    string lpApplicationName,
    IntPtr lpCommandLine,
    IntPtr lpProcessAttributes,
    IntPtr lpThreadAttributes,
    [MarshalAs(UnmanagedType.Bool)] bool bInheritHandles,
    uint dwCreationFlags,
    IntPtr lpEnvironment,
    string lpCurrentDirectory,
    IntPtr lpStartupInfo,
    IntPtr lpProcessInformation
  );

  [DllImport("kernel32.dll", ExactSpelling = true, SetLastError = true)]
  static extern IntPtr GetStdHandle(int nStdHandle);

  [DllImport("kernel32.dll", ExactSpelling = true, SetLastError = true)]
  [return: MarshalAs(UnmanagedType.Bool)]
  static extern bool DuplicateHandle(
    IntPtr hSourceProcessHandle,
    IntPtr hSourceHandle,
    IntPtr hTargetProcessHandle,
    out IntPtr lpTargetHandle,
    uint dwDesiredAccess,
    [MarshalAs(UnmanagedType.Bool)] bool bInheritHandle,
    uint dwOptions
  );

  [DllImport("kernel32.dll", ExactSpelling = true, SetLastError = true)]
  [return: MarshalAs(UnmanagedType.Bool)]
  static extern bool InitializeProcThreadAttributeList(IntPtr lpAttributeList, uint dwAttributeCount, uint dwFlags, ref UIntPtr lpSize);

  [DllImport("kernel32.dll", ExactSpelling = true, SetLastError = true)]
  [return: MarshalAs(UnmanagedType.Bool)]
  static extern bool UpdateProcThreadAttribute(
    IntPtr lpAttributeList,
    uint dwFlags,
    UIntPtr attribute,
    IntPtr lpValue,
    UIntPtr cbSize,
    IntPtr lpPreviousValue,
    IntPtr lpReturnSize
  );

  [DllImport("kernel32.dll", ExactSpelling = true)]
  static extern void DeleteProcThreadAttributeList(IntPtr lpAttributeList);

  [DllImport("kernel32.dll", ExactSpelling = true, SetLastError = true)]
  [return: MarshalAs(UnmanagedType.Bool)]
  static extern bool IsProcessInJob(IntPtr processHandle, IntPtr jobHandle, [MarshalAs(UnmanagedType.Bool)] out bool result);

  [DllImport("kernel32.dll", ExactSpelling = true, SetLastError = true)]
  static extern uint ResumeThread(IntPtr hThread);

  [DllImport("kernel32.dll", ExactSpelling = true, SetLastError = true)]
  static extern uint WaitForSingleObject(IntPtr hHandle, uint dwMilliseconds);

  [DllImport("kernel32.dll", ExactSpelling = true, SetLastError = true)]
  [return: MarshalAs(UnmanagedType.Bool)]
  static extern bool GetExitCodeProcess(IntPtr hProcess, out uint lpExitCode);

  [DllImport("kernel32.dll", ExactSpelling = true, SetLastError = true)]
  [return: MarshalAs(UnmanagedType.Bool)]
  static extern bool CloseHandle(IntPtr hObject);

  [DllImport("kernel32.dll", ExactSpelling = true, CharSet = CharSet.Unicode, SetLastError = true)]
  static extern IntPtr FindFirstChangeNotificationW(string lpPathName, [MarshalAs(UnmanagedType.Bool)] bool bWatchSubtree, uint dwNotifyFilter);

  [DllImport("kernel32.dll", ExactSpelling = true, SetLastError = true)]
  [return: MarshalAs(UnmanagedType.Bool)]
  static extern bool FindNextChangeNotification(IntPtr hChangeHandle);

  [DllImport("kernel32.dll", ExactSpelling = true, SetLastError = true)]
  [return: MarshalAs(UnmanagedType.Bool)]
  static extern bool FindCloseChangeNotification(IntPtr hChangeHandle);

  struct MonotonicClock {
    readonly long start;
    readonly long frequency;
    public MonotonicClock(bool unused) {
      long freq;
      long now;
      if (!QueryPerformanceFrequency(out freq) || freq <= 0 || !QueryPerformanceCounter(out now)) {
        throw new Exception("monotonic clock unavailable");
      }
      frequency = freq;
      start = now;
    }
    public long ElapsedMilliseconds() {
      long now;
      QueryPerformanceCounter(out now);
      long delta = now - start;
      if (delta <= 0) return 0;
      long seconds = delta / frequency;
      long remainder = delta % frequency;
      return seconds * 1000L + (remainder * 1000L) / frequency;
    }
  }

  sealed class StrictJsonParser {
    readonly string text;
    int pos;
    int depth;
    const int MaxDepth = 64;

    StrictJsonParser(string text) {
      this.text = text;
    }

    public static object Parse(string text) {
      if (text == null) throw new Exception("invalid json");
      var parser = new StrictJsonParser(text);
      object value = parser.ParseValue();
      parser.SkipWhitespace();
      if (parser.pos != parser.text.Length) throw new Exception("trailing json content");
      return value;
    }

    void SkipWhitespace() {
      while (pos < text.Length) {
        char c = text[pos];
        if (c == ' ' || c == '\t' || c == '\r' || c == '\n') pos++;
        else break;
      }
    }

    object ParseValue() {
      SkipWhitespace();
      if (pos >= text.Length) throw new Exception("unexpected end of json");
      char c = text[pos];
      if (c == '{') return ParseObject();
      if (c == '[') return ParseArray();
      if (c == '"') return ParseString();
      if (c == 't') return ParseLiteral("true", true);
      if (c == 'f') return ParseLiteral("false", false);
      if (c == 'n') return ParseLiteral("null", null);
      if (c == '-' || (c >= '0' && c <= '9')) return ParseNumber();
      throw new Exception("unexpected json token");
    }

    object ParseLiteral(string expected, object value) {
      if (pos + expected.Length > text.Length) throw new Exception("truncated json literal");
      for (int i = 0; i < expected.Length; i++) {
        if (text[pos + i] != expected[i]) throw new Exception("invalid json literal");
      }
      pos += expected.Length;
      return value;
    }

    Dictionary<string, object> ParseObject() {
      if (++depth > MaxDepth) throw new Exception("json depth exceeded");
      pos++; // '{'
      var map = new Dictionary<string, object>(StringComparer.Ordinal);
      SkipWhitespace();
      if (pos < text.Length && text[pos] == '}') {
        pos++;
        depth--;
        return map;
      }
      while (true) {
        SkipWhitespace();
        if (pos >= text.Length || text[pos] != '"') throw new Exception("expected json object key");
        string key = ParseString();
        SkipWhitespace();
        if (pos >= text.Length || text[pos] != ':') throw new Exception("expected json colon");
        pos++;
        object value = ParseValue();
        if (map.ContainsKey(key)) throw new Exception("duplicate json key");
        map[key] = value;
        SkipWhitespace();
        if (pos >= text.Length) throw new Exception("unterminated json object");
        char next = text[pos];
        if (next == '}') {
          pos++;
          depth--;
          return map;
        }
        if (next != ',') throw new Exception("expected comma in json object");
        pos++;
      }
    }

    List<object> ParseArray() {
      if (++depth > MaxDepth) throw new Exception("json depth exceeded");
      pos++; // '['
      var list = new List<object>();
      SkipWhitespace();
      if (pos < text.Length && text[pos] == ']') {
        pos++;
        depth--;
        return list;
      }
      while (true) {
        list.Add(ParseValue());
        SkipWhitespace();
        if (pos >= text.Length) throw new Exception("unterminated json array");
        char next = text[pos];
        if (next == ']') {
          pos++;
          depth--;
          return list;
        }
        if (next != ',') throw new Exception("expected comma in json array");
        pos++;
      }
    }

    static int HexDigit(char c) {
      if (c >= '0' && c <= '9') return c - '0';
      if (c >= 'a' && c <= 'f') return c - 'a' + 10;
      if (c >= 'A' && c <= 'F') return c - 'A' + 10;
      throw new Exception("invalid unicode escape");
    }

    string ParseString() {
      pos++; // '"'
      int start = pos;
      StringBuilder sb = null;
      while (pos < text.Length) {
        char c = text[pos];
        if (c == '"') {
          if (sb == null) {
            string plain = text.Substring(start, pos - start);
            pos++;
            return plain;
          }
          if (pos > start) sb.Append(text, start, pos - start);
          pos++;
          return sb.ToString();
        }
        if (c < 0x20) throw new Exception("unescaped control character");
        if (c == '\\') {
          if (sb == null) sb = new StringBuilder(Math.Max(16, pos - start + 16));
          if (pos > start) sb.Append(text, start, pos - start);
          pos++;
          if (pos >= text.Length) throw new Exception("unterminated json escape");
          char esc = text[pos++];
          if (esc == '"') sb.Append('"');
          else if (esc == '\\') sb.Append('\\');
          else if (esc == '/') sb.Append('/');
          else if (esc == 'b') sb.Append('\b');
          else if (esc == 'f') sb.Append('\f');
          else if (esc == 'n') sb.Append('\n');
          else if (esc == 'r') sb.Append('\r');
          else if (esc == 't') sb.Append('\t');
          else if (esc == 'u') {
            if (pos + 4 > text.Length) throw new Exception("truncated unicode escape");
            int unit = (HexDigit(text[pos]) << 12) |
              (HexDigit(text[pos + 1]) << 8) |
              (HexDigit(text[pos + 2]) << 4) |
              HexDigit(text[pos + 3]);
            pos += 4;
            sb.Append((char)unit);
          } else {
            throw new Exception("invalid json escape");
          }
          start = pos;
        } else {
          pos++;
        }
      }
      throw new Exception("unterminated json string");
    }

    object ParseNumber() {
      int start = pos;
      bool isFloat = false;
      if (text[pos] == '-') pos++;
      if (pos >= text.Length) throw new Exception("invalid json number");
      if (text[pos] == '0') {
        pos++;
        if (pos < text.Length && text[pos] >= '0' && text[pos] <= '9') {
          throw new Exception("leading zero in json number");
        }
      } else if (text[pos] >= '1' && text[pos] <= '9') {
        pos++;
        while (pos < text.Length && text[pos] >= '0' && text[pos] <= '9') pos++;
      } else {
        throw new Exception("invalid json number");
      }
      if (pos < text.Length && text[pos] == '.') {
        isFloat = true;
        pos++;
        if (pos >= text.Length || text[pos] < '0' || text[pos] > '9') {
          throw new Exception("invalid json fraction");
        }
        while (pos < text.Length && text[pos] >= '0' && text[pos] <= '9') pos++;
      }
      if (pos < text.Length && (text[pos] == 'e' || text[pos] == 'E')) {
        isFloat = true;
        pos++;
        if (pos < text.Length && (text[pos] == '+' || text[pos] == '-')) pos++;
        if (pos >= text.Length || text[pos] < '0' || text[pos] > '9') {
          throw new Exception("invalid json exponent");
        }
        while (pos < text.Length && text[pos] >= '0' && text[pos] <= '9') pos++;
      }
      string slice = text.Substring(start, pos - start);
      if (!isFloat) {
        return long.Parse(slice, NumberStyles.AllowLeadingSign, CultureInfo.InvariantCulture);
      }
      return double.Parse(slice, NumberStyles.Float, CultureInfo.InvariantCulture);
    }
  }

  static string RequireString(Dictionary<string, object> map, string key) {
    object raw;
    if (!map.TryGetValue(key, out raw)) throw new Exception("missing field: " + key);
    string value = raw as string;
    if (value == null) throw new Exception("invalid string field: " + key);
    return value;
  }

  static string[] RequireStringArray(Dictionary<string, object> map, string key) {
    object raw;
    if (!map.TryGetValue(key, out raw)) throw new Exception("missing field: " + key);
    var items = raw as List<object>;
    if (items == null) throw new Exception("invalid array field: " + key);
    var result = new string[items.Count];
    for (int i = 0; i < items.Count; i++) {
      string entry = items[i] as string;
      if (entry == null) throw new Exception("invalid array entry: " + key);
      result[i] = entry;
    }
    return result;
  }

  static int RequirePositiveInt(Dictionary<string, object> map, string key) {
    object raw;
    if (!map.TryGetValue(key, out raw) || !(raw is long)) {
      throw new Exception("invalid integer field: " + key);
    }
    long value = (long)raw;
    if (value <= 0 || value > int.MaxValue) {
      throw new Exception("out of range integer field: " + key);
    }
    return (int)value;
  }

  static void PublishRecord(string statusDir, string name, string text) {
    string pending = Path.Combine(statusDir, name + ".tmp");
    byte[] bytes = Utf8Strict.GetBytes(text);
    using (var stream = File.Open(pending, FileMode.CreateNew, FileAccess.Write, FileShare.None)) {
      stream.Write(bytes, 0, bytes.Length);
      stream.Flush();
    }
    File.Move(pending, Path.Combine(statusDir, name));
  }

  static string ReadBoundedShared(string path, int limit, string oversizeMessage) {
    using (var stream = File.Open(path, FileMode.Open, FileAccess.Read, FileShare.Read | FileShare.Delete)) {
      var buffer = new byte[limit + 1];
      int offset = 0;
      while (offset < buffer.Length) {
        int count = stream.Read(buffer, offset, buffer.Length - offset);
        if (count == 0) break;
        offset += count;
      }
      if (offset > limit) throw new Exception(oversizeMessage);
      return Utf8Strict.GetString(buffer, 0, offset);
    }
  }

  static void WaitForFile(string statusDir, string filePath, ref MonotonicClock clock, long limitMs, string timeoutMessage) {
    if (File.Exists(filePath)) return;
    IntPtr watch = FindFirstChangeNotificationW(statusDir, false, FILE_NOTIFY_CHANGE_FILE_NAME);
    bool validWatch = watch != IntPtr.Zero && watch != new IntPtr(-1);
    try {
      if (validWatch) {
        while (!File.Exists(filePath)) {
          long remaining = limitMs - clock.ElapsedMilliseconds();
          if (remaining <= 0) throw new Exception(timeoutMessage);
          uint waitMs = remaining > 50L ? 50u : (uint)remaining;
          uint waited = WaitForSingleObject(watch, waitMs);
          if (waited == WAIT_OBJECT_0) {
            if (!FindNextChangeNotification(watch)) break;
          }
        }
        if (File.Exists(filePath)) return;
      }
    } finally {
      if (validWatch) FindCloseChangeNotification(watch);
    }
    int pollMs = 1;
    while (!File.Exists(filePath)) {
      long remaining = limitMs - clock.ElapsedMilliseconds();
      if (remaining <= 0) throw new Exception(timeoutMessage);
      int sleepMs = remaining < pollMs ? (int)Math.Max(1L, remaining) : pollMs;
      Thread.Sleep(sleepMs);
      if (pollMs < 10) {
        pollMs = pollMs == 1 ? 2 : (pollMs == 2 ? 5 : 10);
      }
    }
  }

  static IntPtr CopyStandardHandle(IntPtr source) {
    if (source == IntPtr.Zero || source == new IntPtr(-1)) {
      throw new Exception("standard handle unavailable");
    }
    IntPtr copy;
    IntPtr self = new IntPtr(-1);
    // DUPLICATE_SAME_ACCESS (2) on an inheritable copy leaves the borrowed handle untouched.
    if (!DuplicateHandle(self, source, self, out copy, 0, true, 2)) {
      throw new Exception("duplicate handle failed: " + Marshal.GetLastWin32Error());
    }
    return copy;
  }

  static string FormatHandle(IntPtr handle) {
    if (IntPtr.Size == 8) {
      return unchecked((ulong)handle.ToInt64()).ToString(CultureInfo.InvariantCulture);
    }
    return unchecked((uint)handle.ToInt32()).ToString(CultureInfo.InvariantCulture);
  }

  public static int Main() {
    string status = Environment.GetEnvironmentVariable("AGENTICS_LAUNCH_STATUS");
    if (string.IsNullOrEmpty(status)) return 125;
    string stage = "read launch metadata";
    try {
      string launchPath = Path.Combine(status, "launch.json");
      var description = StrictJsonParser.Parse(File.ReadAllText(launchPath, Utf8Strict)) as Dictionary<string, object>;
      if (description == null) throw new Exception("invalid launch metadata");
      string application = RequireString(description, "application");
      string commandLineText = RequireString(description, "commandLine");
      string cwd = RequireString(description, "cwd");
      string[] environmentEntries = RequireStringArray(description, "environment");
      int startupLimit = RequirePositiveInt(description, "readyTimeoutMs");

      stage = "delete launch metadata";
      File.Delete(launchPath);
      if (File.Exists(launchPath)) throw new Exception("metadata remains");

      stage = "create job";
      IntPtr job = CreateJobObjectW(IntPtr.Zero, null);
      if (job == IntPtr.Zero) throw new Exception("cannot create job");
      uint handleFlags;
      if (!GetHandleInformation(job, out handleFlags) || (handleFlags & 1u) != 0u) {
        throw new Exception("job is inheritable");
      }
      int pointerSize = IntPtr.Size;
      int limitsSize = pointerSize == 8 ? 144 : 112;
      IntPtr limits = Marshal.AllocHGlobal(limitsSize);
      try {
        for (int i = 0; i < limitsSize; i++) Marshal.WriteByte(limits, i, 0);
        Marshal.WriteInt32(limits, 16, 0x2000); // JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
        if (!SetInformationJobObject(job, 9, limits, (uint)limitsSize)) {
          throw new Exception("cannot configure job");
        }
        if (!AssignProcessToJobObject(job, new IntPtr(-1))) {
          throw new Exception("cannot join job");
        }
      } finally {
        Marshal.FreeHGlobal(limits);
      }

      long created, exited, kernel, user;
      uint currentPid = GetCurrentProcessId();
      if (!GetProcessTimes(new IntPtr(-1), out created, out exited, out kernel, out user)) {
        throw new Exception("cannot read launcher identity");
      }
      string expectedPid = currentPid.ToString(CultureInfo.InvariantCulture);
      string createdText = unchecked((ulong)created).ToString(CultureInfo.InvariantCulture);
      string handleText = FormatHandle(job);
      string metadata = "{\"version\":1,\"launcherPid\":\"" + expectedPid +
        "\",\"creationTime\":\"" + createdText +
        "\",\"jobHandle\":\"" + handleText + "\"}";
      PublishRecord(status, "job.json", metadata);

      stage = "await readiness";
      var startupClock = new MonotonicClock(false);
      string readyPath = Path.Combine(status, "ready");
      WaitForFile(status, readyPath, ref startupClock, startupLimit, "readiness deadline exceeded");
      Dictionary<string, object> ready;
      try {
        string readyText = ReadBoundedShared(readyPath, 1024, "readiness record too large");
        ready = StrictJsonParser.Parse(readyText) as Dictionary<string, object>;
      } finally {
        File.Delete(readyPath);
      }
      // Removing this check permits an unverified readiness record to release target code.
      object readyVersion;
      object readyPid;
      object readyCreated;
      if (ready == null ||
          ready.Count != 3 ||
          !ready.TryGetValue("version", out readyVersion) ||
          !ready.TryGetValue("launcherPid", out readyPid) ||
          !ready.TryGetValue("creationTime", out readyCreated) ||
          !(readyVersion is long) || (long)readyVersion != 1L ||
          !(readyPid is string) || !string.Equals((string)readyPid, expectedPid, StringComparison.Ordinal) ||
          !(readyCreated is string) || !string.Equals((string)readyCreated, createdText, StringComparison.Ordinal)) {
        throw new Exception("readiness identity mismatch");
      }
      if (startupClock.ElapsedMilliseconds() >= startupLimit) {
        throw new Exception("readiness deadline exceeded");
      }

      stage = "create target";
      int startupSize = pointerSize == 8 ? 104 : 68;
      int extendedStartupSize = startupSize + pointerSize;
      int flagsOffset = pointerSize == 8 ? 60 : 44;
      int standardOffset = pointerSize == 8 ? 80 : 56;
      int processSize = 2 * pointerSize + 8;
      // CREATE_NO_WINDOW | CREATE_UNICODE_ENVIRONMENT | CREATE_SUSPENDED.
      uint creationFlags = 0x08000404u;
      IntPtr targetIn = IntPtr.Zero;
      IntPtr targetOut = IntPtr.Zero;
      IntPtr targetErr = IntPtr.Zero;
      IntPtr targetProcess = IntPtr.Zero;
      IntPtr targetThread = IntPtr.Zero;
      IntPtr startupInfo = IntPtr.Zero;
      IntPtr processInfo = IntPtr.Zero;
      IntPtr environmentBlock = IntPtr.Zero;
      IntPtr commandLine = IntPtr.Zero;
      IntPtr attributeList = IntPtr.Zero;
      bool attributeListReady = false;
      IntPtr handleList = IntPtr.Zero;
      int code = 125;
      try {
        if (startupClock.ElapsedMilliseconds() >= startupLimit) {
          throw new Exception("startup deadline exceeded");
        }
        IntPtr sourceIn = GetStdHandle(-10);
        IntPtr sourceOut = GetStdHandle(-11);
        IntPtr sourceErr = GetStdHandle(-12);
        targetIn = CopyStandardHandle(sourceIn);
        targetOut = CopyStandardHandle(sourceOut);
        targetErr = CopyStandardHandle(sourceErr);

        startupInfo = Marshal.AllocHGlobal(extendedStartupSize);
        processInfo = Marshal.AllocHGlobal(processSize);
        for (int i = 0; i < extendedStartupSize; i++) Marshal.WriteByte(startupInfo, i, 0);
        for (int i = 0; i < processSize; i++) Marshal.WriteByte(processInfo, i, 0);
        Marshal.WriteInt32(startupInfo, 0, startupSize);
        Marshal.WriteInt32(startupInfo, flagsOffset, 0x101);
        Marshal.WriteIntPtr(startupInfo, standardOffset, targetIn);
        Marshal.WriteIntPtr(startupInfo, standardOffset + pointerSize, targetOut);
        Marshal.WriteIntPtr(startupInfo, standardOffset + 2 * pointerSize, targetErr);

        string environmentText = string.Join("\0", environmentEntries) + "\0";
        environmentBlock = Marshal.StringToHGlobalUni(environmentText);
        commandLine = Marshal.StringToHGlobalUni(commandLineText);

        stage = "configure target inheritance";
        int handleListSize = 3 * pointerSize;
        handleList = Marshal.AllocHGlobal(handleListSize);
        Marshal.WriteIntPtr(handleList, 0, targetIn);
        Marshal.WriteIntPtr(handleList, pointerSize, targetOut);
        Marshal.WriteIntPtr(handleList, 2 * pointerSize, targetErr);
        UIntPtr attributeSize = UIntPtr.Zero;
        // The null sizing call returns ERROR_INSUFFICIENT_BUFFER (122) and the required size.
        if (InitializeProcThreadAttributeList(IntPtr.Zero, 1, 0, ref attributeSize) ||
            Marshal.GetLastWin32Error() != 122) {
          throw new Exception("cannot size process attributes");
        }
        ulong attributeBytes = attributeSize.ToUInt64();
        if (attributeBytes == 0 || attributeBytes > int.MaxValue) {
          throw new Exception("invalid process attribute size");
        }
        attributeList = Marshal.AllocHGlobal((int)attributeBytes);
        if (!InitializeProcThreadAttributeList(attributeList, 1, 0, ref attributeSize)) {
          throw new Exception("init process attributes failed: " + Marshal.GetLastWin32Error());
        }
        attributeListReady = true;
        // PROC_THREAD_ATTRIBUTE_HANDLE_LIST limits bInheritHandles to these three owned copies.
        if (!UpdateProcThreadAttribute(
              attributeList,
              0,
              new UIntPtr(0x00020002u),
              handleList,
              new UIntPtr((uint)handleListSize),
              IntPtr.Zero,
              IntPtr.Zero)) {
          throw new Exception("update process attributes failed: " + Marshal.GetLastWin32Error());
        }
        Marshal.WriteInt32(startupInfo, 0, extendedStartupSize);
        Marshal.WriteIntPtr(startupInfo, startupSize, attributeList);
        creationFlags |= 0x00080000u; // EXTENDED_STARTUPINFO_PRESENT

        stage = "create target";
        if (!CreateProcessW(
              application,
              commandLine,
              IntPtr.Zero,
              IntPtr.Zero,
              true,
              creationFlags,
              environmentBlock,
              cwd,
              startupInfo,
              processInfo)) {
          throw new Exception("create process failed: " + Marshal.GetLastWin32Error());
        }
        targetProcess = Marshal.ReadIntPtr(processInfo, 0);
        targetThread = Marshal.ReadIntPtr(processInfo, pointerSize);
        int signedPid = Marshal.ReadInt32(processInfo, 2 * pointerSize);
        string targetPid = unchecked((uint)signedPid).ToString(CultureInfo.InvariantCulture);
        bool member;
        if (!IsProcessInJob(targetProcess, job, out member) || !member) {
          throw new Exception("target Job membership mismatch");
        }
        long targetCreated, targetExited, targetKernel, targetUser;
        if (!GetProcessTimes(targetProcess, out targetCreated, out targetExited, out targetKernel, out targetUser)) {
          throw new Exception("read target times failed: " + Marshal.GetLastWin32Error());
        }
        string targetCreatedText = unchecked((ulong)targetCreated).ToString(CultureInfo.InvariantCulture);
        string targetHandleText = FormatHandle(targetProcess);
        string targetIdentity = "{\"version\":1,\"pid\":\"" + targetPid + "\",\"creationTime\":\"" + targetCreatedText + "\"";
        PublishRecord(status, "target.json", targetIdentity + ",\"processHandle\":\"" + targetHandleText + "\"}");
        PublishRecord(status, "pid", targetPid);
        if (startupClock.ElapsedMilliseconds() >= startupLimit) {
          throw new Exception("startup deadline exceeded");
        }
        if (ResumeThread(targetThread) == 0xFFFFFFFFu) {
          throw new Exception("resume thread failed: " + Marshal.GetLastWin32Error());
        }

        // The original process handle remains valid even if the target exits here.
        string targetReadyPath = Path.Combine(status, "target.ready");
        WaitForFile(status, targetReadyPath, ref startupClock, startupLimit, "target acknowledgement deadline exceeded");
        string ack = ReadBoundedShared(targetReadyPath, 1024, "target acknowledgement too large");
        if (!string.Equals(ack, targetIdentity + "}", StringComparison.Ordinal)) {
          throw new Exception("target acknowledgement identity mismatch");
        }
        if (startupClock.ElapsedMilliseconds() >= startupLimit) {
          throw new Exception("target acknowledgement deadline exceeded");
        }
        File.Move(targetReadyPath, Path.Combine(status, "target.accepted"));
        if (WaitForSingleObject(targetProcess, INFINITE) != WAIT_OBJECT_0) {
          throw new Exception("wait target failed: " + Marshal.GetLastWin32Error());
        }
        uint targetCode;
        if (!GetExitCodeProcess(targetProcess, out targetCode)) {
          throw new Exception("read exit code failed: " + Marshal.GetLastWin32Error());
        }
        code = unchecked((int)targetCode);
      } finally {
        Exception closeError = null;
        IntPtr[] processHandles = new IntPtr[] { targetThread, targetProcess };
        for (int i = 0; i < processHandles.Length; i++) {
          IntPtr handle = processHandles[i];
          if (handle != IntPtr.Zero && !CloseHandle(handle)) {
            if (closeError == null) closeError = new Exception("close process handle failed");
          }
        }
        if (attributeListReady) {
          try {
            DeleteProcThreadAttributeList(attributeList);
          } catch (Exception ex) {
            if (closeError == null) closeError = ex;
          }
        }
        IntPtr[] pointers = new IntPtr[] {
          attributeList, handleList, commandLine, environmentBlock, processInfo, startupInfo
        };
        for (int i = 0; i < pointers.Length; i++) {
          IntPtr ptr = pointers[i];
          if (ptr != IntPtr.Zero) {
            try {
              Marshal.FreeHGlobal(ptr);
            } catch (Exception ex) {
              if (closeError == null) closeError = ex;
            }
          }
        }
        IntPtr[] stdHandles = new IntPtr[] { targetErr, targetOut, targetIn };
        for (int i = 0; i < stdHandles.Length; i++) {
          IntPtr handle = stdHandles[i];
          if (handle != IntPtr.Zero && !CloseHandle(handle)) {
            if (closeError == null) closeError = new Exception("close standard handle failed");
          }
        }
        if (closeError != null) throw closeError;
      }
      // Process exit closes the self-owned Job. Closing it explicitly here would kill
      // this launcher before its target's exit code reaches the engine.
      return code;
    } catch {
      try {
        File.WriteAllText(Path.Combine(status, "error.txt"), "launcher " + stage + " failed");
      } catch {
      }
      return 125;
    }
  }
}
`;

export interface WindowsManagedLauncherOptions {
  readonly cscPath?: string;
  readonly cacheDir?: string;
  readonly compileTimeoutMs?: number;
  readonly signal?: AbortSignal;
}

const MAX_COMPILE_TIMEOUT_MS = 15_000;
const MIN_COMPILE_BUDGET_MS = 2_000;
const ABORT_SETTLE_WAIT_MS = 250;
const DEFAULT_CACHE_SEGMENTS = ["agentics", "managed-launcher"] as const;
const WINDOWS_DRIVE_PATH = /^[A-Za-z]:[\\/]/;

interface DefaultWindowsCache {
  readonly base: string;
  readonly dir: string;
  readonly present: boolean;
}

type CachedExecutableState = "valid" | "missing" | "invalid";
type DefaultSegmentsState = "present" | "missing" | "invalid";

function envValue(
  env: Readonly<Record<string, string | undefined>>,
  name: string,
): string | undefined {
  const direct = env[name];
  if (direct !== undefined) return direct;
  // On Windows, Node's process.env lookup is already case-insensitive.
  if (env === process.env && process.platform === "win32") return undefined;
  const wanted = name.toUpperCase();
  for (const [key, value] of Object.entries(env)) {
    if (value !== undefined && key.toUpperCase() === wanted) {
      return value;
    }
  }
  return undefined;
}

function canonicalLocalAppDataPath(candidate: string): string | null {
  if (
    candidate === "" ||
    candidate.includes("\0") ||
    !WINDOWS_DRIVE_PATH.test(candidate)
  ) {
    return null;
  }
  try {
    const resolved = realpathSync.native(candidate);
    if (resolved.includes("\0") || !WINDOWS_DRIVE_PATH.test(resolved)) {
      return null;
    }
    return resolved;
  } catch {
    return null;
  }
}

function inspectDefaultSegments(base: string): DefaultSegmentsState {
  let current = base;
  for (let i = 0; i < DEFAULT_CACHE_SEGMENTS.length; i += 1) {
    current = path.win32.join(current, DEFAULT_CACHE_SEGMENTS[i]!);
    try {
      const stat = lstatSync(current);
      if (!stat.isDirectory() || stat.isSymbolicLink()) return "invalid";
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        // When the first child is absent, confirm base itself is a directory;
        // once a child exists under base, base is already known to be one.
        if (i === 0) {
          try {
            if (!statSync(base).isDirectory()) return "invalid";
          } catch {
            return "invalid";
          }
        }
        return "missing";
      }
      return "invalid";
    }
  }
  return "present";
}

function verifyDefaultCachePresent(cache: DefaultWindowsCache): boolean {
  let current = cache.base;
  for (const segment of DEFAULT_CACHE_SEGMENTS) {
    current = path.win32.join(current, segment);
    try {
      const stat = lstatSync(current);
      if (!stat.isDirectory() || stat.isSymbolicLink()) return false;
    } catch {
      return false;
    }
  }
  return current === cache.dir;
}

async function ensureDefaultCacheDir(
  cache: DefaultWindowsCache,
): Promise<boolean> {
  let current = cache.base;
  for (const segment of DEFAULT_CACHE_SEGMENTS) {
    current = path.win32.join(current, segment);
    try {
      await mkdir(current);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") return false;
    }
    try {
      const stat = lstatSync(current);
      if (!stat.isDirectory() || stat.isSymbolicLink()) return false;
    } catch {
      return false;
    }
  }
  return current === cache.dir;
}

/**
 * Resolve the per-user Windows cache root (`%LOCALAPPDATA%\agentics\managed-launcher`,
 * falling back to `%USERPROFILE%\AppData\Local\agentics\managed-launcher` when
 * `LOCALAPPDATA` is unset in an allowlisted environment). Never falls back to
 * `TEMP`/`TMP` so private caller temp directories stay empty after a run.
 */
function resolveDefaultWindowsCacheDir(
  hostEnv: Readonly<Record<string, string | undefined>> = process.env,
): DefaultWindowsCache | null {
  const localAppData = envValue(hostEnv, "LOCALAPPDATA");
  let baseCandidate: string | null = null;
  if (localAppData !== undefined && localAppData !== "") {
    baseCandidate = localAppData;
  } else {
    const userProfile = envValue(hostEnv, "USERPROFILE");
    if (
      userProfile !== undefined &&
      userProfile !== "" &&
      !userProfile.includes("\0") &&
      WINDOWS_DRIVE_PATH.test(userProfile)
    ) {
      baseCandidate = path.win32.join(userProfile, "AppData", "Local");
    }
  }
  if (baseCandidate === null) return null;
  const base = canonicalLocalAppDataPath(baseCandidate);
  if (base === null) return null;
  const segmentsState = inspectDefaultSegments(base);
  if (segmentsState === "invalid") return null;
  return {
    base,
    dir: path.win32.join(base, ...DEFAULT_CACHE_SEGMENTS),
    present: segmentsState === "present",
  };
}

function inspectCachedExecutable(filePath: string): CachedExecutableState {
  try {
    const stat = lstatSync(filePath);
    return stat.isFile() && !stat.isSymbolicLink() && stat.size > 0
      ? "valid"
      : "invalid";
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT"
      ? "missing"
      : "invalid";
  }
}

interface InFlightCompilation {
  promise: Promise<string | null>;
  waiters: number;
  settled: boolean;
  abort(): void;
}

const compiledLaunchers = new Map<string, string | null>();
const inFlightCompilations = new Map<string, InFlightCompilation>();

function findCompiler(systemRoot: string, cscPath?: string): string | null {
  if (cscPath !== undefined) {
    return existsSync(cscPath) ? cscPath : null;
  }
  const kinds =
    process.arch === "ia32"
      ? ["Framework", "Framework64"]
      : ["Framework64", "Framework"];
  for (const kind of kinds) {
    const candidate = path.win32.join(
      systemRoot,
      "Microsoft.NET",
      kind,
      "v4.0.30319",
      "csc.exe",
    );
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

/** True when the adapter is using the unmodified bundled `windows-launcher.ps1`. */
export function isDefaultWindowsLauncherScript(launcherPath: string): boolean {
  if (process.platform === "win32") {
    return (
      path.win32.resolve(launcherPath).toLowerCase() ===
      path.win32.resolve(defaultLauncherScript).toLowerCase()
    );
  }
  return path.resolve(launcherPath) === path.resolve(defaultLauncherScript);
}

/** Evict a cached launcher executable after an unexpected spawn failure. */
export function invalidateWindowsManagedLauncher(executablePath: string): void {
  for (const [key, value] of compiledLaunchers) {
    if (value === executablePath) compiledLaunchers.delete(key);
  }
}

function startCompilation(
  cacheKey: string,
  compiler: string,
  target: string,
  cacheDir: string,
  defaultCache: DefaultWindowsCache | null,
  systemRoot: string,
): InFlightCompilation {
  let aborted = false;
  let timedOut = false;
  let child: ChildProcess | undefined;
  let timeoutTimer: ReturnType<typeof setTimeout> | undefined;

  const entry: InFlightCompilation = {
    promise: Promise.resolve(null),
    waiters: 0,
    settled: false,
    abort() {
      if (entry.settled || aborted) return;
      aborted = true;
      if (inFlightCompilations.get(cacheKey) === entry) {
        inFlightCompilations.delete(cacheKey);
      }
      if (timeoutTimer !== undefined) {
        clearTimeout(timeoutTimer);
        timeoutTimer = undefined;
      }
      if (child && child.exitCode === null && child.signalCode === null) {
        try {
          child.kill();
        } catch {
          // Ignore kill failures if the compiler already exited.
        }
      }
    },
  };

  inFlightCompilations.set(cacheKey, entry);

  const run = async (): Promise<string | null> => {
    let executable: string | null = null;
    let cacheable = true;
    let scratch: string | undefined;
    try {
      if (defaultCache !== null) {
        const ready = await ensureDefaultCacheDir(defaultCache);
        if (!ready) {
          cacheable = false;
          return null;
        }
      } else {
        await mkdir(cacheDir, { recursive: true });
      }
      if (aborted) {
        cacheable = false;
        return null;
      }
      scratch = await mkdtemp(path.join(cacheDir, "agentics-launcher-build-"));
      if (aborted) {
        cacheable = false;
        return null;
      }
      const sourceFile = path.join(scratch, "launcher.cs");
      const built = path.join(scratch, "launcher.exe");
      await writeFile(sourceFile, managedLauncherSource, "utf8");
      if (aborted) {
        cacheable = false;
        return null;
      }
      // Keep csc.exe scratch files inside our private build directory so the
      // caller's TEMP/TMP directory is never touched during compilation.
      const compilerEnv: Record<string, string> = {
        SYSTEMROOT: systemRoot,
        TEMP: scratch,
        TMP: scratch,
      };
      const outcome = await new Promise<{
        code: number | null;
        signal: NodeJS.Signals | null;
        error?: Error;
      }>((resolve) => {
        let done = false;
        const finish = (result: {
          code: number | null;
          signal: NodeJS.Signals | null;
          error?: Error;
        }) => {
          if (done) return;
          done = true;
          if (timeoutTimer !== undefined) {
            clearTimeout(timeoutTimer);
            timeoutTimer = undefined;
          }
          resolve(result);
        };
        const proc = spawn(
          compiler,
          [
            "/nologo",
            "/target:winexe",
            "/platform:anycpu",
            "/optimize+",
            "/codepage:65001",
            "/out:" + built,
            sourceFile,
          ],
          {
            shell: false,
            windowsHide: true,
            stdio: "ignore",
            env: compilerEnv,
          },
        );
        child = proc;
        timeoutTimer = setTimeout(() => {
          timedOut = true;
          try {
            proc.kill();
          } catch {
            // Ignore kill failures if the compiler already exited.
          }
        }, MAX_COMPILE_TIMEOUT_MS);
        timeoutTimer.unref();
        proc.once("error", (error) =>
          finish({ code: null, signal: null, error }),
        );
        proc.once("close", (code, signal) => finish({ code, signal }));
        if (aborted) {
          try {
            proc.kill();
          } catch {
            // Ignore kill failures if the compiler already exited.
          }
        }
      });

      if (timedOut || aborted) {
        cacheable = false;
      } else if (outcome.code === 0 && !outcome.error && existsSync(built)) {
        if (defaultCache !== null && !verifyDefaultCachePresent(defaultCache)) {
          cacheable = false;
        } else {
          const existingState = inspectCachedExecutable(target);
          if (existingState === "missing") {
            const pending = `${target}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
            try {
              await rename(built, pending);
              await rename(pending, target);
            } catch {
              await rm(pending, { force: true }).catch(() => {
                // Best-effort cleanup after a concurrent publisher won the race.
              });
            }
          }
          if (
            inspectCachedExecutable(target) === "valid" &&
            (defaultCache === null || verifyDefaultCachePresent(defaultCache))
          ) {
            executable = target;
          } else {
            cacheable = false;
          }
        }
      }
    } catch {
      // Any host without a usable framework keeps the PowerShell fallback.
    } finally {
      if (scratch !== undefined) {
        await rm(scratch, {
          recursive: true,
          force: true,
          maxRetries: 5,
          retryDelay: 20,
        }).catch(() => {
          // Best-effort cleanup of the temporary compiler directory.
        });
      }
      entry.settled = true;
      if (inFlightCompilations.get(cacheKey) === entry) {
        inFlightCompilations.delete(cacheKey);
      }
    }
    if (cacheable || executable !== null) {
      compiledLaunchers.set(cacheKey, executable);
    }
    return executable;
  };

  entry.promise = run();
  return entry;
}

async function awaitCompilation(
  entry: InFlightCompilation,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<string | null> {
  if (signal?.aborted || timeoutMs <= 0) return null;
  entry.waiters++;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  try {
    return await new Promise<string | null>((resolve) => {
      let finished = false;
      const done = (value: string | null) => {
        if (finished) return;
        finished = true;
        if (timer !== undefined) {
          clearTimeout(timer);
          timer = undefined;
        }
        if (onAbort && signal) {
          signal.removeEventListener("abort", onAbort);
          onAbort = undefined;
        }
        resolve(value);
      };
      onAbort = () => done(null);
      if (signal) {
        if (signal.aborted) {
          done(null);
          return;
        }
        signal.addEventListener("abort", onAbort, { once: true });
      }
      timer = setTimeout(() => done(null), timeoutMs);
      timer.unref();
      void entry.promise.then(done, () => done(null));
    });
  } finally {
    entry.waiters--;
    if (entry.waiters === 0 && !entry.settled) {
      entry.abort();
      await new Promise<void>((resolve) => {
        const settleTimer = setTimeout(resolve, ABORT_SETTLE_WAIT_MS);
        settleTimer.unref();
        void entry.promise.then(
          () => {
            clearTimeout(settleTimer);
            resolve();
          },
          () => {
            clearTimeout(settleTimer);
            resolve();
          },
        );
      });
    }
  }
}

/**
 * Asynchronously compile (once per content hash, coalescing concurrent
 * resolutions) and cache the native C# managed-process launcher `.exe` outside
 * any Job Object under `%LOCALAPPDATA%\agentics\managed-launcher` (or
 * `%USERPROFILE%\AppData\Local\agentics\managed-launcher` when `LOCALAPPDATA`
 * is unset), keeping caller `TEMP`/`TMP` directories clean. Returns `null` when
 * unavailable, when no safe per-user cache directory can be resolved, or when
 * the caller's compile budget/signal expires so the caller falls back cleanly
 * to `powershell.exe -File windows-launcher.ps1`.
 */
export async function resolveWindowsManagedLauncher(
  systemRoot: string,
  _env: Readonly<Record<string, string>>,
  options: WindowsManagedLauncherOptions = {},
): Promise<string | null> {
  if (process.platform !== "win32" || options.signal?.aborted) return null;
  const defaultCache =
    options.cacheDir === undefined ? resolveDefaultWindowsCacheDir() : null;
  const cacheDir = options.cacheDir ?? defaultCache?.dir ?? null;
  if (cacheDir === null) return null;
  const cacheKey = `${systemRoot.toLowerCase()}\0${cacheDir.toLowerCase()}\0${options.cscPath?.toLowerCase() ?? ""}`;
  const cached = compiledLaunchers.get(cacheKey);
  if (cached !== undefined) {
    if (cached === null) return null;
    if (
      (defaultCache === null || defaultCache.present) &&
      inspectCachedExecutable(cached) === "valid"
    ) {
      return cached;
    }
    compiledLaunchers.delete(cacheKey);
  }
  const compiler = findCompiler(systemRoot, options.cscPath);
  if (!compiler) {
    compiledLaunchers.set(cacheKey, null);
    return null;
  }
  const hash = createHash("sha256")
    .update(compiler.toLowerCase())
    .update("\0")
    .update(process.arch)
    .update("\0")
    .update(managedLauncherSource)
    .digest("hex")
    .slice(0, 16);
  const target = path.join(cacheDir, `agentics-managed-launcher-${hash}.exe`);
  if (defaultCache === null || defaultCache.present) {
    const targetState = inspectCachedExecutable(target);
    if (targetState === "valid") {
      compiledLaunchers.set(cacheKey, target);
      return target;
    }
    if (targetState === "invalid") return null;
  }
  const rawTimeout = options.compileTimeoutMs ?? MAX_COMPILE_TIMEOUT_MS;
  const compileBudget = Number.isFinite(rawTimeout)
    ? Math.min(MAX_COMPILE_TIMEOUT_MS, Math.floor(rawTimeout))
    : 0;
  let entry = inFlightCompilations.get(cacheKey);
  if (!entry) {
    if (compileBudget < MIN_COMPILE_BUDGET_MS) return null;
    entry = startCompilation(
      cacheKey,
      compiler,
      target,
      cacheDir,
      defaultCache,
      systemRoot,
    );
  }
  return awaitCompilation(entry, compileBudget, options.signal);
}

export interface DirectoryChangeNotifier {
  version(): number;
  waitAfter(
    seenVersion: number,
    timeoutMs: number,
    wakeups?: readonly Promise<unknown>[],
  ): Promise<void>;
  close(): void;
}

/**
 * Best-effort kernel directory change watcher for handshake status files.
 * Returns `undefined` when watching is unavailable so callers fall back to
 * bounded polling seamlessly.
 */
export function createDirectoryChangeNotifier(
  directory: string,
): DirectoryChangeNotifier | undefined {
  let watcher: FSWatcher;
  let currentVersion = 0;
  let closed = false;
  const listeners = new Set<() => void>();
  const bump = () => {
    currentVersion++;
    for (const listener of listeners) listener();
    listeners.clear();
  };
  try {
    watcher = watch(directory, { persistent: false }, bump);
    watcher.on("error", bump);
  } catch {
    return undefined;
  }
  return {
    version: () => currentVersion,
    waitAfter(seenVersion, timeoutMs, wakeups) {
      if (closed || currentVersion !== seenVersion || timeoutMs <= 0) {
        return Promise.resolve();
      }
      return new Promise<void>((resolve) => {
        let settled = false;
        const done = () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          listeners.delete(done);
          resolve();
        };
        const timer = setTimeout(done, timeoutMs);
        listeners.add(done);
        if (wakeups) {
          for (const wakeup of wakeups) void wakeup.then(done, done);
        }
      });
    },
    close() {
      if (closed) return;
      closed = true;
      bump();
      try {
        watcher.close();
      } catch {
        // Ignore close errors after a failed watcher.
      }
    },
  };
}
