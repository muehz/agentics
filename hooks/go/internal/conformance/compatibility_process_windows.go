package conformance

import (
	"context"
	"fmt"
	"os"
	"os/exec"
	"sync"
	"syscall"
	"unsafe"
)

var (
	compatibilityKernel = syscall.NewLazyDLL("kernel32.dll")
	createJob           = compatibilityKernel.NewProc("CreateJobObjectW")
	setJobInfo          = compatibilityKernel.NewProc("SetInformationJobObject")
	assignJob           = compatibilityKernel.NewProc("AssignProcessToJobObject")
	threadFirst         = compatibilityKernel.NewProc("Thread32First")
	threadNext          = compatibilityKernel.NewProc("Thread32Next")
	openThread          = compatibilityKernel.NewProc("OpenThread")
	threadOwner         = compatibilityKernel.NewProc("GetProcessIdOfThread")
	resumeThread        = compatibilityKernel.NewProc("ResumeThread")
)

// The only nonzero field in JOBOBJECT_EXTENDED_LIMIT_INFORMATION is the
// limit mask. Windows aligns the I/O counters to eight bytes even on 386.
type compatibilityJobLimits struct {
	_     [2]int64 // time limits
	flags uint32
	_     [2]uintptr // working set
	_     uint32     // active process limit
	_     uintptr    // affinity
	_     [2]uint32  // priority and scheduling class
	_     [8 - unsafe.Sizeof(uintptr(0))]byte
	_     [6]uint64  // I/O counters
	_     [4]uintptr // memory limits and peaks
}

func runCompatibilityProcess(ctx context.Context, cmd *exec.Cmd) error {
	const (
		extendedLimitInformation = 9
		killOnJobClose           = 0x2000
	)
	job, _, err := createJob.Call(0, 0)
	if job == 0 {
		return os.NewSyscallError(createJob.Name, err)
	}
	limits := compatibilityJobLimits{flags: killOnJobClose}
	ok, _, err := setJobInfo.Call(job, extendedLimitInformation, uintptr(unsafe.Pointer(&limits)), unsafe.Sizeof(limits))
	if ok == 0 {
		syscall.CloseHandle(syscall.Handle(job))
		return os.NewSyscallError(setJobInfo.Name, err)
	}
	return runCompatibilityInJob(ctx, cmd, syscall.Handle(job))
}

// runCompatibilityInJob owns the only job handle. Closing it stops the whole
// tree, including descendants that have already closed the command's pipes.
func runCompatibilityInJob(ctx context.Context, cmd *exec.Cmd, job syscall.Handle) error {
	const createSuspended = 0x00000004
	closeJob := sync.OnceValue(func() error { return syscall.CloseHandle(job) })
	defer closeJob()
	cmd.SysProcAttr = &syscall.SysProcAttr{CreationFlags: createSuspended}
	if cmd.Args[0] == "cmd.exe" {
		// cmd /s /c requires raw shell syntax. Go's normal argv quoting
		// would backslash-escape the approved wrapper's embedded quotes.
		cmd.SysProcAttr.CmdLine = syscall.EscapeArg(cmd.Path) + " /d /s /c \"" + cmd.Args[4] + "\""
	}
	// CommandContext can cancel as soon as Start returns. Do not close the
	// job while setup still uses its handle, or before it owns the process.
	ready := make(chan struct{})
	cmd.Cancel = func() error {
		<-ready
		return closeJob()
	}
	if err := cmd.Start(); err != nil {
		return err
	}
	err := assignAndResume(ctx, cmd.Process, job)
	close(ready)
	if err != nil {
		// Assignment may have failed, leaving the suspended process outside
		// the job. Kill it directly and reap it before returning the cause.
		_ = cmd.Process.Kill()
		_ = cmd.Wait()
		return err
	}
	// os/exec stops watching the context when the launcher exits. Keep the
	// deadline active while Wait drains pipes inherited by its descendants.
	stop := context.AfterFunc(ctx, func() { _ = closeJob() })
	defer stop()
	return cmd.Wait()
}

func assignAndResume(ctx context.Context, process *os.Process, job syscall.Handle) error {
	var assignErr error
	if err := process.WithHandle(func(handle uintptr) {
		if ok, _, err := assignJob.Call(uintptr(job), handle); ok == 0 {
			assignErr = os.NewSyscallError(assignJob.Name, err)
		}
	}); err != nil {
		return err
	}
	if assignErr != nil {
		return assignErr
	}

	// Go closes the initial thread handle in StartProcess. The launcher is
	// still suspended and has not run any user code to create more threads.
	snapshot, err := syscall.CreateToolhelp32Snapshot(syscall.TH32CS_SNAPTHREAD, 0)
	if err != nil {
		return os.NewSyscallError("CreateToolhelp32Snapshot", err)
	}
	defer syscall.CloseHandle(snapshot)
	var entry struct { // THREADENTRY32
		size, usage, id, owner uint32
		_                      [3]uint32
	}
	for next := threadFirst; ; next = threadNext {
		entry.size = uint32(unsafe.Sizeof(entry))
		if ok, _, err := next.Call(uintptr(snapshot), uintptr(unsafe.Pointer(&entry))); ok == 0 {
			return os.NewSyscallError(next.Name, err)
		}
		if entry.owner == uint32(process.Pid) {
			return resumeCompatibilityThread(ctx, entry.id, entry.owner)
		}
	}
}

func resumeCompatibilityThread(ctx context.Context, id, owner uint32) error {
	const suspendResume, queryLimitedInformation = 0x0002, 0x0800
	thread, _, err := openThread.Call(suspendResume|queryLimitedInformation, 0, uintptr(id))
	if thread == 0 {
		return os.NewSyscallError(openThread.Name, err)
	}
	defer syscall.CloseHandle(syscall.Handle(thread))
	// Never resume a thread whose ID was reused after the snapshot.
	if pid, _, err := threadOwner.Call(thread); pid == 0 {
		return os.NewSyscallError(threadOwner.Name, err)
	} else if pid != uintptr(owner) {
		return fmt.Errorf("compatibility thread %d changed owner", id)
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	count, _, err := resumeThread.Call(thread)
	if uint32(count) == ^uint32(0) {
		return os.NewSyscallError(resumeThread.Name, err)
	}
	if count != 1 {
		return fmt.Errorf("unexpected compatibility thread suspend count %d", count)
	}
	return nil
}
