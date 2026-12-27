package argv

import (
	"path"
	"strings"
)

// curlOptionRows defines the closed curl option grammar shared between upload
// guards and destination parsers. -h and --help remain ArityValue to preserve
// commandguard transfer-rule parity.
var curlOptionRows = combineOptions(
	valueOptions(
		"-E", "-K", "-C", "-b", "-c", "-d", "-D", "-F", "-P", "-H", "-h", "-m",
		"-o", "-x", "-U", "-Q", "-r", "-e", "-X", "-Y", "-y", "-t", "-z", "-T",
		"-u", "-A", "-w",
		"--abstract-unix-socket", "--alt-svc", "--aws-sigv4", "--cacert",
		"--capath", "--cert", "--cert-type", "--ciphers", "--config",
		"--connect-timeout", "--connect-to", "--continue-at", "--cookie",
		"--cookie-jar", "--create-file-mode", "--crlfile", "--curves", "--data",
		"--data-ascii", "--data-binary", "--data-raw", "--data-urlencode",
		"--delegation", "--dns-interface", "--dns-ipv4-addr", "--dns-ipv6-addr",
		"--dns-servers", "--doh-url", "--dump-header", "--egd-file", "--engine",
		"--etag-compare", "--etag-save", "--expect100-timeout", "--form",
		"--form-string", "--ftp-account", "--ftp-alternative-to-user",
		"--ftp-method", "--ftp-port", "--ftp-ssl-ccc-mode",
		"--happy-eyeballs-timeout-ms", "--haproxy-clientip", "--header", "--help",
		"--hostpubmd5", "--hostpubsha256", "--hsts", "--interface",
		"--ipfs-gateway", "--json", "--keepalive-time", "--key", "--key-type",
		"--krb", "--libcurl", "--limit-rate", "--local-port", "--login-options",
		"--mail-auth", "--mail-from", "--mail-rcpt", "--max-filesize",
		"--max-redirs", "--max-time", "--netrc-file", "--noproxy",
		"--oauth2-bearer", "--output", "--output-dir", "--parallel-max", "--pass",
		"--pinnedpubkey", "--preproxy", "--proto", "--proto-default",
		"--proto-redir", "--proxy", "--proxy-cacert", "--proxy-capath",
		"--proxy-cert", "--proxy-cert-type", "--proxy-ciphers",
		"--proxy-crlfile", "--proxy-header", "--proxy-key", "--proxy-key-type",
		"--proxy-pass", "--proxy-pinnedpubkey", "--proxy-service-name",
		"--proxy-tls13-ciphers", "--proxy-tlsauthtype", "--proxy-tlspassword",
		"--proxy-tlsuser", "--proxy-user", "--proxy1.0", "--pubkey", "--quote",
		"--random-file", "--range", "--rate", "--referer", "--request",
		"--request-target", "--resolve", "--retry", "--retry-delay",
		"--retry-max-time", "--sasl-authzid", "--service-name", "--socks4",
		"--socks4a", "--socks5", "--socks5-gssapi-service",
		"--socks5-hostname", "--speed-limit", "--speed-time", "--stderr",
		"--telnet-option", "--tftp-blksize", "--time-cond", "--tls-max",
		"--tls13-ciphers", "--tlsauthtype", "--tlspassword", "--tlsuser",
		"--trace", "--trace-ascii", "--trace-config", "--unix-socket",
		"--upload-file", "--url", "--url-query", "--user", "--user-agent",
		"--variable", "--write-out",
	),
	flagOptions(
		"-a", "-q", "-f", "-s", "-S", "-k", "-L", "-I", "-G", "-g", "-i", "-j",
		"-l", "-M", "-:", "-N", "-Z", "-#", "-p", "-J", "-O", "-R", "-0", "-2",
		"-3", "-1", "-4", "-6", "-B", "-v", "-V",
		"--remote-name", "--remote-name-all", "--remote-header-name",
		"--no-remote-name", "--no-remote-name-all", "--no-remote-header-name",
		"--silent", "--show-error", "--location", "--fail", "--fail-with-body",
		"--insecure", "--verbose", "--include", "--head", "--compressed",
		"--globoff", "--get", "--http1.1", "--http2", "--ipv4", "--ipv6",
		"--parallel", "--create-dirs", "--disable", "--remote-time",
		"--progress-bar", "--no-buffer", "--raw", "--netrc", "--netrc-optional",
		"--location-trusted", "--proxytunnel", "--ssl", "--ssl-reqd",
		"--tlsv1", "--tlsv1.2", "--tlsv1.3", "--no-keepalive", "--tcp-nodelay",
		"--tr-encoding", "--xattr", "--show-headers", "--styled-output",
		"--no-styled-output", "--version", "--next",
	),
)

var curlSpec = NewSpec(curlOptionRows...).With(Clusters, ReadNonLiteral)

// CurlSpec returns the curl option grammar with short option clustering and
// non-literal option text matching enabled.
func CurlSpec() Spec {
	return curlSpec
}

// CurlWrites describes the files and directories a curl invocation may write.
type CurlWrites struct {
	Files            []Word
	Dirs             []Word
	OutputDir        Word
	HasOutputDir     bool
	DynamicOutputDir bool
	UnnamedWrite     bool
	Unknown          bool
}

// ReadCurlWrites parses curl arguments and returns the write targets,
// final operation's output-directory state, and any unnamed or unreadable write indicators.
func ReadCurlWrites(args []Word) CurlWrites {
	out, _ := readCurlWrites(args)
	return out
}

// CurlWritesUnnamed reports whether any operation writes a file whose name
// is not an explicit argument, including a basename derived from a URL.
func CurlWritesUnnamed(args []Word) bool {
	out, remote := readCurlWrites(args)
	return remote || out.UnnamedWrite
}

func readCurlWrites(args []Word) (CurlWrites, bool) {
	var out CurlWrites
	var remote bool
	scan := curlSpec.Scan(args)
	if scan.Problem != nil {
		out.Unknown = true
	}
	end := scan.End()
	var op curlOperation
	next := func() {
		if op.finish(&out) {
			remote = true
		}
		op = curlOperation{}
		out.OutputDir, out.HasOutputDir, out.DynamicOutputDir = Word{}, false, false
	}

	var secondaryFiles []Word

	for _, arg := range scan.Args {
		if arg.Role == RoleOperand {
			op.url(arg.Word)
			continue
		}
		if end >= 0 && arg.At >= end {
			continue
		}
		if arg.Role == RoleUnknown {
			out.Unknown = true
		}
		if arg.Role == RoleUnknown || arg.Role == RoleOption {
			for k := 0; k+1 < len(arg.Letters); k++ {
				switch arg.Letters[k] {
				case 'O':
					op.output(true)
				case 'J':
					op.remoteHeaderName = true
				case ':':
					next()
				}
			}
		}
		if arg.Role != RoleOption {
			continue
		}
		if scan.MissingValue(arg) {
			out.Unknown = true
		}
		if flagWithJoinedValue(curlSpec, arg) {
			out.Unknown = true
			continue
		}
		switch arg.Name {
		case "-:", "--next":
			next()
		case "-h", "--help":
			if arg.HasValue && strings.HasPrefix(arg.Value.Text, "-") {
				out.Unknown = true
			}
		case "-o", "--output":
			op.output(false)
			if arg.HasValue && !(arg.Value.Literal && arg.Value.Text == "-") {
				op.outputTargets = append(op.outputTargets, arg.Value)
			}
		case "-O", "--remote-name":
			op.output(true)
		case "--remote-name-all":
			op.remoteNameAll = true
		case "--no-remote-name":
			// Only a remote-name default needs an explicit stdout slot.
			if op.remoteNameAll {
				op.output(false)
			}
		case "--no-remote-name-all":
			op.remoteNameAll = false
		case "-J", "--remote-header-name":
			op.remoteHeaderName = true
		case "--no-remote-header-name":
			op.remoteHeaderName = false
		case "-K", "--config":
			// Configs may specify secondary writes outside --output-dir.
			out.UnnamedWrite = true
			out.Dirs = appendUniqueWord(out.Dirs, Word{Text: ".", Literal: true})
		case "--output-dir":
			out.HasOutputDir = true
			if scan.MissingValue(arg) || !arg.Value.Literal {
				out.DynamicOutputDir = true
				if arg.HasValue {
					out.OutputDir = arg.Value
				} else {
					out.OutputDir = Word{}
				}
			} else {
				out.DynamicOutputDir = false
				out.OutputDir = arg.Value
			}
		case "--url":
			if arg.HasValue {
				op.url(arg.Value)
			}
		case "-D", "--dump-header", "-c", "--cookie-jar", "--trace", "--trace-ascii", "--stderr":
			if arg.HasValue && !(arg.Value.Literal && arg.Value.Text == "-") {
				secondaryFiles = append(secondaryFiles, arg.Value)
			}
		case "--etag-save", "--hsts", "--alt-svc", "--libcurl":
			if arg.HasValue {
				secondaryFiles = append(secondaryFiles, arg.Value)
			}
		}
	}

	if op.finish(&out) {
		remote = true
	}
	out.Files = append(out.Files, secondaryFiles...)
	return out, remote
}

type curlOperation struct {
	outputTargets, urls             []Word
	remoteNameAll, remoteHeaderName bool
	remote                          []bool
	outputs                         int
}

// Curl pairs the nth output option with the nth URL, in either order.
// An explicit output (even stdout) overrides that URL's default.
func (op *curlOperation) output(remote bool) {
	if op.outputs < len(op.remote) {
		op.remote[op.outputs] = remote
	} else {
		op.remote = append(op.remote, remote)
	}
	op.outputs++
}

func (op *curlOperation) url(u Word) {
	if len(op.urls) == len(op.remote) {
		op.remote = append(op.remote, op.remoteNameAll)
	}
	op.urls = append(op.urls, u)
}

func (op curlOperation) finish(out *CurlWrites) bool {
	literalOutputDir := out.HasOutputDir && !out.DynamicOutputDir && out.OutputDir.Literal && out.OutputDir.Text != ""
	dirForUnnamed := func() Word {
		if literalOutputDir {
			return out.OutputDir
		}
		return Word{Text: ".", Literal: true}
	}

	for _, target := range op.outputTargets {
		if !target.Literal {
			out.Files = append(out.Files, target)
			if literalOutputDir {
				out.Dirs = appendUniqueWord(out.Dirs, out.OutputDir)
			} else if out.DynamicOutputDir {
				out.UnnamedWrite = true
			}
			continue
		}
		if literalOutputDir && !isCurlAbsolutePath(target.Text) {
			out.Files = append(out.Files, Word{Text: path.Join(out.OutputDir.Text, target.Text), Literal: true})
		} else {
			out.Files = append(out.Files, target)
		}
	}

	hasRemote := false
	for i, u := range op.urls {
		if !op.remote[i] {
			continue
		}
		hasRemote = true
		base, ok := curlURLBasename(u)
		if !ok {
			out.UnnamedWrite = true
			out.Dirs = appendUniqueWord(out.Dirs, dirForUnnamed())
			continue
		}
		if literalOutputDir {
			out.Files = append(out.Files, Word{Text: path.Join(out.OutputDir.Text, base), Literal: true})
		} else {
			out.Files = append(out.Files, Word{Text: base, Literal: true})
		}
	}
	// -J changes how a remote filename is chosen, but never enables file output.
	if hasRemote && op.remoteHeaderName {
		out.UnnamedWrite = true
		out.Dirs = appendUniqueWord(out.Dirs, dirForUnnamed())
	}
	return hasRemote
}

func curlURLBasename(w Word) (string, bool) {
	if !w.Literal {
		return "", false
	}
	t := w.Text
	if i := strings.IndexAny(t, "?#"); i >= 0 {
		t = t[:i]
	}
	base := t[strings.LastIndexByte(t, '/')+1:]
	if base == "" || strings.ContainsAny(base, "$`*?[{") {
		return "", false
	}
	return base, true
}

func isCurlAbsolutePath(p string) bool {
	if path.IsAbs(p) || strings.HasPrefix(p, `\\`) {
		return true
	}
	return len(p) >= 3 &&
		((p[0] >= 'A' && p[0] <= 'Z') || (p[0] >= 'a' && p[0] <= 'z')) &&
		p[1] == ':' && (p[2] == '/' || p[2] == '\\')
}

func appendUniqueWord(dst []Word, w Word) []Word {
	for _, existing := range dst {
		if existing == w {
			return dst
		}
	}
	return append(dst, w)
}
