package argv

import (
	"reflect"
	"testing"
)

func TestCurlSpecParityAndFlags(t *testing.T) {
	spec := CurlSpec()
	if spec.has(FoldNames) || spec.has(Abbreviations) || spec.has(AnyLetter) {
		t.Fatalf("CurlSpec must not enable FoldNames, Abbreviations, or AnyLetter")
	}
	if !spec.has(Clusters) || !spec.has(ReadNonLiteral) {
		t.Fatalf("CurlSpec must enable Clusters and ReadNonLiteral")
	}

	// -h and --help remain ArityValue for transfers.go parity.
	for _, name := range []string{"-h", "--help"} {
		arity, ok := spec.OptionArity(name)
		if !ok || arity != ArityValue {
			t.Errorf("OptionArity(%q) = (%v, %v), want (ArityValue, true)", name, arity, ok)
		}
	}

	// Verify key long boolean flags and remote-name toggles exist as ArityFlag.
	for _, name := range []string{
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
	} {
		arity, ok := spec.OptionArity(name)
		if !ok || arity != ArityFlag {
			t.Errorf("OptionArity(%q) = (%v, %v), want (ArityFlag, true)", name, arity, ok)
		}
	}

	// Verify every option from transfers.go:200-291 is present with its exact arity.
	valueNames := []string{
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
	}
	for _, name := range valueNames {
		arity, ok := spec.OptionArity(name)
		if !ok || arity != ArityValue {
			t.Errorf("OptionArity(%q) = (%v, %v), want (ArityValue, true)", name, arity, ok)
		}
	}

	shortFlags := []string{
		"-a", "-q", "-f", "-s", "-S", "-k", "-L", "-I", "-G", "-g", "-i", "-j",
		"-l", "-M", "-:", "-N", "-Z", "-#", "-p", "-J", "-O", "-R", "-0", "-2",
		"-3", "-1", "-4", "-6", "-B", "-v", "-V",
	}
	for _, name := range shortFlags {
		arity, ok := spec.OptionArity(name)
		if !ok || arity != ArityFlag {
			t.Errorf("OptionArity(%q) = (%v, %v), want (ArityFlag, true)", name, arity, ok)
		}
	}
}

func syn(text string) Word {
	return Word{Text: text, Literal: true}
}

func TestReadCurlWrites(t *testing.T) {
	tests := []struct {
		name string
		in   []Word
		want CurlWrites
	}{
		{
			name: "plain GET writes nothing",
			in:   words("-sS", "https://example.com/a.sh"),
			want: CurlWrites{},
		},
		{
			name: "operation-local output and remote name",
			in:   words("-O", "https://example.com/one", "--next", "--output-dir", "/out", "-o", "two", "u", "-:", "-o", "three", "v"),
			want: CurlWrites{Files: []Word{syn("one"), syn("/out/two"), lit("three")}},
		},
		{
			name: "explicit -o and --output",
			in:   words("-o", "out.sh", "--output=/tmp/b.sh", "https://example.com/a"),
			want: CurlWrites{
				Files: []Word{lit("out.sh"), joinedValue(lit("--output=/tmp/b.sh"), "/tmp/b.sh")},
			},
		},
		{
			name: "clustered -sSo and -sSotarget",
			in:   words("-sSo", "f1", "-sSotarget", "https://example.com/a"),
			want: CurlWrites{
				Files: []Word{lit("f1"), joinedValue(lit("-sSotarget"), "target")},
			},
		},
		{
			name: "stdout sentinel skipped for -o",
			in:   words("-o", "-", "https://example.com/a"),
			want: CurlWrites{},
		},
		{
			name: "clustered -sSLO strips query and fragment",
			in:   words("-sSLO", "https://example.com/dir/script.sh?v=1#top"),
			want: CurlWrites{
				Files: []Word{syn("script.sh")},
			},
		},
		{
			name: "remote-name-all and --no-remote-name toggling",
			in:   words("-O", "--no-remote-name", "--remote-name-all", "https://example.com/a.txt"),
			want: CurlWrites{
				Files: []Word{syn("a.txt")},
			},
		},
		{
			name: "a later output choice does not cancel the first",
			in:   words("-O", "--no-remote-name", "https://example.com/a.txt"),
			want: CurlWrites{Files: []Word{syn("a.txt")}},
		},
		{
			name: "negation without a remote default does not take an output slot",
			in:   words("-O", "one", "--no-remote-name", "-O", "two", "three"),
			want: CurlWrites{Files: []Word{syn("one"), syn("two")}},
		},
		{
			name: "output choices pair by index even after URLs",
			in:   words("a", "b", "-o", "-", "-O", "--no-remote-name", "c"),
			want: CurlWrites{Files: []Word{syn("b")}},
		},
		{
			name: "remote name default applies when each URL is added",
			in:   words("--remote-name-all", "--url", "one", "--no-remote-name-all", "two"),
			want: CurlWrites{Files: []Word{syn("one")}},
		},
		{
			name: "explicit stdout overrides first URL only",
			in:   words("--remote-name-all", "--no-remote-name", "one", "two"),
			want: CurlWrites{Files: []Word{syn("two")}},
		},
		{
			name: "remote-name-all disabled by --no-remote-name-all",
			in:   words("--remote-name-all", "--no-remote-name-all", "https://example.com/a.txt"),
			want: CurlWrites{},
		},
		{
			name: "never misread -u user:O or -H X: -O as -O",
			in:   words("-u", "user:O", "-H", "X: -O", "https://example.com/a.sh"),
			want: CurlWrites{},
		},
		{
			name: "--url option feeds -O basename",
			in:   words("-O", "--url", "https://example.com/fromopt.sh"),
			want: CurlWrites{
				Files: []Word{syn("fromopt.sh")},
			},
		},
		{
			name: "post-double-dash URL operand feeds -O and stops option scan",
			in:   words("-O", "--", "-o", "https://example.com/run.sh"),
			want: CurlWrites{
				Files: []Word{syn("-o")},
			},
		},
		{
			name: "-O with empty basename is unnamed write",
			in:   words("-O", "https://example.com/"),
			want: CurlWrites{
				Dirs:         []Word{syn(".")},
				UnnamedWrite: true,
			},
		},
		{
			name: "-O with expansion chars in basename is unnamed write",
			in:   words("-O", "https://example.com/{a,b}"),
			want: CurlWrites{
				Dirs:         []Word{syn(".")},
				UnnamedWrite: true,
			},
		},
		{
			name: "-O with dynamic URL is unnamed write and unknown",
			in:   []Word{lit("-O"), expanded("https://example.com/$FILE")},
			want: CurlWrites{
				Dirs:         []Word{syn(".")},
				UnnamedWrite: true,
				Unknown:      true,
			},
		},
		{
			name: "literal --output-dir joins relative -o and -O",
			in:   words("--output-dir", "/ws", "-o", "rel.sh", "first", "-O", "https://example.com/sub/other.sh"),
			want: CurlWrites{
				Files:        []Word{syn("/ws/rel.sh"), syn("/ws/other.sh")},
				OutputDir:    lit("/ws"),
				HasOutputDir: true,
			},
		},
		{
			name: "literal --output-dir does not join absolute -o",
			in:   words("--output-dir=/ws", "-o", "/tmp/abs.sh", "https://example.com/a"),
			want: CurlWrites{
				Files:        []Word{lit("/tmp/abs.sh")},
				OutputDir:    joinedValue(lit("--output-dir=/ws"), "/ws"),
				HasOutputDir: true,
			},
		},
		{
			name: "literal --output-dir with dynamic -o emits file and output dir",
			in:   []Word{lit("--output-dir"), lit("/ws"), lit("-o"), expanded("$OUT"), lit("https://example.com/a")},
			want: CurlWrites{
				Files:        []Word{expanded("$OUT")},
				Dirs:         []Word{lit("/ws")},
				OutputDir:    lit("/ws"),
				HasOutputDir: true,
			},
		},
		{
			name: "dynamic --output-dir keeps relative -o and -O unjoined",
			in:   []Word{lit("--output-dir"), expanded("$DIR"), lit("-o"), lit("rel.sh"), lit("first"), lit("-O"), lit("https://example.com/b.sh")},
			want: CurlWrites{
				Files:            []Word{lit("rel.sh"), syn("b.sh")},
				OutputDir:        expanded("$DIR"),
				HasOutputDir:     true,
				DynamicOutputDir: true,
			},
		},
		{
			name: "dynamic --output-dir with dynamic -o sets UnnamedWrite",
			in:   []Word{lit("--output-dir"), expanded("$DIR"), lit("-o"), expanded("$OUT"), lit("https://example.com/a")},
			want: CurlWrites{
				Files:            []Word{expanded("$OUT")},
				OutputDir:        expanded("$DIR"),
				HasOutputDir:     true,
				DynamicOutputDir: true,
				UnnamedWrite:     true,
			},
		},
		{
			name: "dynamic --output-dir with -J sets UnnamedWrite and dot dir",
			in:   []Word{lit("--output-dir"), expanded("$DIR"), lit("-J"), lit("-O"), lit("https://example.com/a.sh")},
			want: CurlWrites{
				Files:            []Word{syn("a.sh")},
				Dirs:             []Word{syn(".")},
				OutputDir:        expanded("$DIR"),
				HasOutputDir:     true,
				DynamicOutputDir: true,
				UnnamedWrite:     true,
			},
		},
		{
			name: "-J alone leaves output on stdout",
			in:   words("-J", "https://example.com/a"),
			want: CurlWrites{},
		},
		{
			name: "header naming does not cross operation boundaries",
			in:   words("-J", "u", "--next", "-O", "https://example.com/a"),
			want: CurlWrites{Files: []Word{syn("a")}},
		},
		{
			name: "-OJ permits a server-selected filename",
			in:   words("-OJ", "https://example.com/a"),
			want: CurlWrites{
				Files:        []Word{syn("a")},
				Dirs:         []Word{syn(".")},
				UnnamedWrite: true,
			},
		},
		{
			name: "-sSJ toggled off by --no-remote-header-name",
			in:   words("-sSJ", "--no-remote-header-name", "https://example.com/a"),
			want: CurlWrites{},
		},
		{
			name: "-K - sets UnnamedWrite and dot dir",
			in:   words("-K", "-", "https://example.com/a"),
			want: CurlWrites{
				Dirs:         []Word{syn(".")},
				UnnamedWrite: true,
			},
		},
		{
			name: "config writes are independent of --output-dir",
			in:   words("--output-dir", "/ws", "--config", "curl.cfg"),
			want: CurlWrites{
				Dirs:         []Word{syn(".")},
				OutputDir:    lit("/ws"),
				HasOutputDir: true,
				UnnamedWrite: true,
			},
		},
		{
			name: "secondary file-writing flags and stdout exclusions",
			in: words(
				"-D", "-", "-D", "hdr.txt",
				"-c", "-", "--cookie-jar", "cookies.txt",
				"--trace", "-", "--trace-ascii", "trace.txt",
				"--stderr", "-", "--stderr", "err.log",
				"--etag-save", "etag.txt", "--hsts", "hsts.txt",
				"--alt-svc", "altsvc.txt", "--libcurl", "code.c",
				"https://example.com/a",
			),
			want: CurlWrites{
				Files: []Word{
					lit("hdr.txt"), lit("cookies.txt"), lit("trace.txt"),
					lit("err.log"), lit("etag.txt"), lit("hsts.txt"),
					lit("altsvc.txt"), lit("code.c"),
				},
			},
		},
		{
			name: "-h consuming dash-prefixed option sets Unknown",
			in:   words("-h", "-o", "f"),
			want: CurlWrites{
				Unknown: true,
			},
		},
		{
			name: "unknown option and missing value set Unknown",
			in:   words("--mystery-flag", "-o"),
			want: CurlWrites{
				Unknown: true,
			},
		},
		{
			name: "non-literal option sets Unknown",
			in:   []Word{expanded("-o"), lit("out.sh"), lit("https://example.com/a")},
			want: CurlWrites{
				Files:   []Word{lit("out.sh")},
				Unknown: true,
			},
		},
		{
			name: "missing --output-dir marks DynamicOutputDir and Unknown",
			in:   words("-o", "out.sh", "--output-dir"),
			want: CurlWrites{
				Files:            []Word{lit("out.sh")},
				HasOutputDir:     true,
				DynamicOutputDir: true,
				Unknown:          true,
			},
		},
		{
			name: "joined value on flag sets Unknown without enabling flag",
			in:   words("--remote-name=false", "https://example.com/a.sh"),
			want: CurlWrites{
				Unknown: true,
			},
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			got := ReadCurlWrites(tc.in)
			if !reflect.DeepEqual(got, tc.want) {
				t.Fatalf("ReadCurlWrites(%v) =\n  %+v\nwant\n  %+v", tc.in, got, tc.want)
			}
		})
	}
}

func TestReadCopyDest(t *testing.T) {
	tests := []struct {
		name string
		verb string
		in   []Word
		want CopyDest
	}{
		{
			name: "cp positional src and dst",
			verb: "cp",
			in:   words("-a", "src", "dst"),
			want: CopyDest{
				Sources:        []Word{lit("src")},
				Destination:    lit("dst"),
				HasDestination: true,
				Operands:       []Word{lit("src"), lit("dst")},
			},
		},
		{
			name: "cp multiple sources with -Z flag",
			verb: "cp",
			in:   words("-Z", "a", "b", "dir"),
			want: CopyDest{
				Sources:        []Word{lit("a"), lit("b")},
				Destination:    lit("dir"),
				HasDestination: true,
				Operands:       []Word{lit("a"), lit("b"), lit("dir")},
			},
		},
		{
			name: "cp -t DIR and reordered -S",
			verb: "cp",
			in:   words("-vt", "/ws", "a", "b", "-S", ".bak"),
			want: CopyDest{
				Sources:        []Word{lit("a"), lit("b")},
				Destination:    lit("/ws"),
				HasDestination: true,
				TargetDir:      lit("/ws"),
				HasTargetDir:   true,
				Operands:       []Word{lit("a"), lit("b")},
			},
		},
		{
			name: "cp attached -tDIR and --target-directory=DIR",
			verb: "mv",
			in:   words("-Rt/ws1", "--target-directory=/ws2", "src"),
			want: CopyDest{
				Sources:        []Word{lit("src")},
				Destination:    joinedValue(lit("--target-directory=/ws2"), "/ws2"),
				HasDestination: true,
				TargetDir:      joinedValue(lit("--target-directory=/ws2"), "/ws2"),
				HasTargetDir:   true,
				Operands:       []Word{lit("src")},
			},
		},
		{
			name: "cp clustered -Dt and -Ft",
			verb: "cp",
			in:   words("-Dt", "/d1", "-Ft", "/d2", "src"),
			want: CopyDest{
				Sources:        []Word{lit("src")},
				Destination:    lit("/d2"),
				HasDestination: true,
				TargetDir:      lit("/d2"),
				HasTargetDir:   true,
				Operands:       []Word{lit("src")},
			},
		},
		{
			name: "dynamic positional operands and dynamic -t",
			verb: "cp",
			in:   []Word{lit("-t"), expanded("$DIR"), expanded("$SRC")},
			want: CopyDest{
				Sources:          []Word{expanded("$SRC")},
				Destination:      expanded("$DIR"),
				HasDestination:   true,
				TargetDir:        expanded("$DIR"),
				HasTargetDir:     true,
				DynamicTargetDir: true,
				Operands:         []Word{expanded("$SRC")},
			},
		},
		{
			name: "install options including reordered -m",
			verb: "install",
			in:   words("-D", "--compare", "--strip", "src", "dst", "-m", "644", "-o", "root", "-g", "wheel"),
			want: CopyDest{
				Sources:        []Word{lit("src")},
				Destination:    lit("dst"),
				HasDestination: true,
				Operands:       []Word{lit("src"), lit("dst")},
			},
		},
		{
			name: "cp rejects install-only -m",
			verb: "cp",
			in:   words("-m", "644", "src", "dst"),
			want: CopyDest{
				Sources:        []Word{lit("644"), lit("src")},
				Destination:    lit("dst"),
				HasDestination: true,
				Operands:       []Word{lit("644"), lit("src"), lit("dst")},
				Unknown:        true,
			},
		},
		{
			name: "double-dash stops option scanning",
			verb: "ln",
			in:   words("-sf", "--", "-t", "/ws"),
			want: CopyDest{
				Sources:        []Word{lit("-t")},
				Destination:    lit("/ws"),
				HasDestination: true,
				Operands:       []Word{lit("-t"), lit("/ws")},
			},
		},
		{
			name: "missing -t value sets Unknown and leaves HasDestination false",
			verb: "cp",
			in:   words("src", "-t"),
			want: CopyDest{
				Sources:          []Word{lit("src")},
				HasTargetDir:     true,
				DynamicTargetDir: true,
				Operands:         []Word{lit("src")},
				Unknown:          true,
			},
		},
		{
			name: "single operand without -t has no destination",
			verb: "cp",
			in:   words("only"),
			want: CopyDest{
				Operands: []Word{lit("only")},
			},
		},
		{
			name: "joined value on ArityFlag sets Unknown",
			verb: "cp",
			in:   words("--force=yes", "src", "dst"),
			want: CopyDest{
				Sources:        []Word{lit("src")},
				Destination:    lit("dst"),
				HasDestination: true,
				Operands:       []Word{lit("src"), lit("dst")},
				Unknown:        true,
			},
		},
		{
			name: "ArityJoined options accepted",
			verb: "cp",
			in:   words("--backup=numbered", "--reflink=auto", "--sparse=always", "--preserve=mode", "--no-preserve=timestamps", "--update=none", "src", "dst"),
			want: CopyDest{
				Sources:        []Word{lit("src")},
				Destination:    lit("dst"),
				HasDestination: true,
				Operands:       []Word{lit("src"), lit("dst")},
			},
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			got := ReadCopyDest(tc.verb, tc.in)
			if !reflect.DeepEqual(got, tc.want) {
				t.Fatalf("ReadCopyDest(%q, %v) =\n  %+v\nwant\n  %+v", tc.verb, tc.in, got, tc.want)
			}
		})
	}
}

func TestReadCopyDestDynamicTarget(t *testing.T) {
	for _, prefix := range []string{"-t", "-vt", "--target-directory="} {
		t.Run(prefix, func(t *testing.T) {
			option := Word{Text: prefix + "$DIR", Raw: prefix + `"$DIR"`, Quoted: true}
			dir := Word{Text: "$DIR", Quoted: true}
			sources := []Word{expanded("$SRC"), lit("hooks.json")}
			got := ReadCopyDest("cp", []Word{sources[0], option, sources[1]})
			want := CopyDest{
				Sources: sources, Operands: sources,
				TargetDir: dir, HasTargetDir: true, DynamicTargetDir: true,
				Destination: dir, HasDestination: true,
			}
			if !reflect.DeepEqual(got, want) {
				t.Fatalf("ReadCopyDest with %s = %+v, want %+v", option.Raw, got, want)
			}
		})
	}
}

func TestReadCopyDestDynamicOptionBoundaries(t *testing.T) {
	src, dst := expanded("$SRC"), expanded("-vt$DIR")
	for _, flag := range []string{"-t", "--target-directory", "--", "-$FLAG", "-Qt$DIR", "-St$DIR"} {
		t.Run(flag, func(t *testing.T) {
			got := ReadCopyDest("mv", []Word{expanded(flag), src, lit("--"), dst})
			want := CopyDest{
				Sources: []Word{src}, Operands: []Word{src, dst},
				Destination: dst, HasDestination: true, Unknown: true,
			}
			if !reflect.DeepEqual(got, want) {
				t.Fatalf("ReadCopyDest with nonliteral %s = %+v, want %+v", flag, got, want)
			}
		})
	}
}

func TestReadSedDest(t *testing.T) {
	tests := []struct {
		name string
		in   []Word
		want SedDest
	}{
		{
			name: "sed -i.bak does not consume script operand",
			in:   words("-i.bak", "s/a/b/", "file.txt"),
			want: SedDest{
				InPlace:  true,
				Operands: []Word{lit("s/a/b/"), lit("file.txt")},
				Files:    []Word{lit("file.txt")},
			},
		},
		{
			name: "BSD sed -ai.bak keeps the file operand",
			in:   words("-ai.bak", "p", "file.txt"),
			want: SedDest{InPlace: true, Operands: words("p", "file.txt"), Files: words("file.txt")},
		},
		{
			name: "sed -ni.bak p file",
			in:   words("-ni.bak", "p", "file.txt"),
			want: SedDest{
				InPlace:  true,
				Operands: []Word{lit("p"), lit("file.txt")},
				Files:    []Word{lit("file.txt")},
			},
		},
		{
			name: "sed -i without suffix does not consume next word",
			in:   words("-i", "s/a/b/", "a.txt", "b.txt"),
			want: SedDest{
				InPlace:  true,
				Operands: []Word{lit("s/a/b/"), lit("a.txt"), lit("b.txt")},
				Files:    []Word{lit("a.txt"), lit("b.txt")},
			},
		},
		{
			name: "sed --in-place and --in-place=.bak",
			in:   words("--in-place", "--in-place=.bak", "-e", "s/a/b/", "file.txt"),
			want: SedDest{
				InPlace:      true,
				HasScriptOpt: true,
				Operands:     []Word{lit("file.txt")},
				Files:        []Word{lit("file.txt")},
			},
		},
		{
			name: "sed -ne and -f mark HasScriptOpt",
			in:   words("-ne", "s/a/b/", "-f", "scr.sed", "a.txt"),
			want: SedDest{
				HasScriptOpt: true,
				Operands:     []Word{lit("a.txt")},
				Files:        []Word{lit("a.txt")},
			},
		},
		{
			name: "sed -- -i stops option parsing",
			in:   words("--", "-i", "file.txt"),
			want: SedDest{
				InPlace:  false,
				Operands: []Word{lit("-i"), lit("file.txt")},
				Files:    []Word{lit("file.txt")},
			},
		},
		{
			name: "sed without -i and with single operand has nil Files",
			in:   words("-n", "1p"),
			want: SedDest{
				Operands: []Word{lit("1p")},
			},
		},
		{
			name: "sed missing -e value and unknown flag",
			in:   words("--bogus", "-e"),
			want: SedDest{
				HasScriptOpt: true,
				Unknown:      true,
			},
		},
		{
			name: "sed dynamic script operand preserves slot without Unknown",
			in:   []Word{lit("-i"), expanded("$SCRIPT"), lit("target.txt")},
			want: SedDest{
				InPlace:  true,
				Operands: []Word{expanded("$SCRIPT"), lit("target.txt")},
				Files:    []Word{lit("target.txt")},
			},
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			got := ReadSedDest(tc.in)
			if !reflect.DeepEqual(got, tc.want) {
				t.Fatalf("ReadSedDest(%v) =\n  %+v\nwant\n  %+v", tc.in, got, tc.want)
			}
		})
	}
}

func TestReadTeeDest(t *testing.T) {
	tests := []struct {
		name string
		in   []Word
		want TeeDest
	}{
		{
			name: "tee -ia and --output-error=warn",
			in:   words("-ia", "--output-error=warn", "-p", "a.log", "b.log"),
			want: TeeDest{
				Operands: []Word{lit("a.log"), lit("b.log")},
				Append:   true,
			},
		},
		{
			name: "tee -- -a file has Append false",
			in:   words("--", "-a", "file"),
			want: TeeDest{
				Operands: []Word{lit("-a"), lit("file")},
				Append:   false,
			},
		},
		{
			name: "tee unknown flag",
			in:   words("--unknown", "file"),
			want: TeeDest{
				Operands: []Word{lit("file")},
				Unknown:  true,
			},
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			got := ReadTeeDest(tc.in)
			if !reflect.DeepEqual(got, tc.want) {
				t.Fatalf("ReadTeeDest(%v) =\n  %+v\nwant\n  %+v", tc.in, got, tc.want)
			}
		})
	}
}

func TestReadRMDest(t *testing.T) {
	tests := []struct {
		name string
		verb string
		in   []Word
		want RMDest
	}{
		{
			name: "rm -rf target",
			verb: "rm",
			in:   words("-rf", "dir"),
			want: RMDest{
				Operands:  []Word{lit("dir")},
				Recursive: true,
				Force:     true,
			},
		},
		{
			name: "rm -- -rf file stops at double-dash",
			verb: "rm",
			in:   words("--", "-rf", "file"),
			want: RMDest{
				Operands: []Word{lit("-rf"), lit("file")},
			},
		},
		{
			name: "rm --interactive=never sets Unknown",
			verb: "rm",
			in:   words("--interactive=never", "-rf", "file"),
			want: RMDest{
				Operands:  []Word{lit("file")},
				Recursive: true,
				Force:     true,
				Unknown:   true,
			},
		},
		{
			name: "unlink rejects any option before --",
			verb: "unlink",
			in:   words("-f", "file"),
			want: RMDest{
				Operands: []Word{lit("file")},
				Unknown:  true,
			},
		},
		{
			name: "unlink allows -- before dash-named file",
			verb: "unlink",
			in:   words("--", "-f"),
			want: RMDest{
				Operands: []Word{lit("-f")},
			},
		},
		{
			name: "shred options",
			verb: "shred",
			in:   words("-fuz", "-n", "3", "-s", "1K", "--remove=wipesync", "secret.bin"),
			want: RMDest{
				Operands: []Word{lit("secret.bin")},
				Force:    true,
			},
		},
		{
			name: "truncate missing -s sets Unknown",
			verb: "truncate",
			in:   words("-c", "-s"),
			want: RMDest{
				Unknown: true,
			},
		},
		{
			name: "truncate -s 0 file",
			verb: "truncate",
			in:   words("-c", "-s", "0", "out.log"),
			want: RMDest{
				Operands: []Word{lit("out.log")},
			},
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			got := ReadRMDest(tc.verb, tc.in)
			if !reflect.DeepEqual(got, tc.want) {
				t.Fatalf("ReadRMDest(%q, %v) =\n  %+v\nwant\n  %+v", tc.verb, tc.in, got, tc.want)
			}
		})
	}
}

func TestReadGitRMDest(t *testing.T) {
	tests := []struct {
		name string
		in   []Word
		want GitRMDest
	}{
		{
			name: "git rm --dry-run",
			in:   words("-rf", "--dry-run", ".agentics/hooks.json"),
			want: GitRMDest{
				Operands: []Word{lit(".agentics/hooks.json")},
				DryRun:   true,
			},
		},
		{
			name: "git rm clustered -fn",
			in:   words("-fn", "a.txt"),
			want: GitRMDest{
				Operands: []Word{lit("a.txt")},
				DryRun:   true,
			},
		},
		{
			name: "git rm --cached",
			in:   words("--cached", "-r", ".agentics/hooks.json"),
			want: GitRMDest{
				Operands: []Word{lit(".agentics/hooks.json")},
				Cached:   true,
			},
		},
		{
			name: "git rm --pathspec-from-file",
			in:   words("--pathspec-from-file", "paths.txt", "--pathspec-file-nul"),
			want: GitRMDest{
				PathspecFromFile: true,
			},
		},
		{
			name: "git rm --pathspec-from-file missing value",
			in:   words("--pathspec-from-file"),
			want: GitRMDest{
				PathspecFromFile: true,
				Unknown:          true,
			},
		},
		{
			name: "git rm -- --dry-run stops option parsing",
			in:   words("--", "--dry-run", "a.txt"),
			want: GitRMDest{
				Operands: []Word{lit("--dry-run"), lit("a.txt")},
			},
		},
		{
			name: "git rm joined value on flag sets Unknown",
			in:   words("--cached=false", "a.txt"),
			want: GitRMDest{
				Operands: []Word{lit("a.txt")},
				Unknown:  true,
			},
		},
		{
			name: "git rm --dry-run=false does not set DryRun",
			in:   words("--dry-run=false", "a.txt"),
			want: GitRMDest{
				Operands: []Word{lit("a.txt")},
				Unknown:  true,
			},
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			got := ReadGitRMDest(tc.in)
			if !reflect.DeepEqual(got, tc.want) {
				t.Fatalf("ReadGitRMDest(%v) =\n  %+v\nwant\n  %+v", tc.in, got, tc.want)
			}
		})
	}
}

func TestReadTarDest(t *testing.T) {
	for _, flag := range []string{"--checkpoint", "--checkpoint=10"} {
		for _, dir := range []string{"/other", "/ws"} {
			got := ReadTarDest(words("-x", flag, "-C", dir, "-f", "archive.tar"))
			if !reflect.DeepEqual(got, TarDest{Extracts: true, Dirs: words(dir)}) {
				t.Errorf("%s: got %+v, want extraction into %s", flag, got, dir)
			}
		}
	}
	for _, flag := range []string{"--exclude-caches", "--exclude-caches-all", "--exclude-caches-under"} {
		got := ReadTarDest(words("-x", flag, "-C", "/other", "-f", "archive.tar"))
		if !reflect.DeepEqual(got, TarDest{Extracts: true, Dirs: words("/other")}) {
			t.Errorf("%s: got %+v, want extraction into /other", flag, got)
		}
	}
	tests := []struct {
		name string
		in   []Word
		want TarDest
	}{
		{
			name: "tar checkpoint action consumes its separate value",
			in:   words("-x", "--checkpoint-action", "dot", "-C", "/other", "-f", "archive.tar"),
			want: TarDest{Extracts: true, Dirs: words("/other")},
		},
		{
			name: "tar old-style xCf /ws a.tar",
			in:   words("xCf", "/ws", "a.tar"),
			want: TarDest{
				Extracts: true,
				Dirs:     []Word{lit("/ws")},
			},
		},
		{
			name: "tar old-style xf a.tar with later -C",
			in:   words("xf", "a.tar", "-C", "/out", "member"),
			want: TarDest{
				Extracts: true,
				Dirs:     []Word{lit("/out")},
				Operands: []Word{lit("member")},
			},
		},
		{
			name: "tar GNU --extract --directory=/ws",
			in:   words("--extract", "--directory=/ws", "-f", "a.tar", "--exclude=*.tmp", "--", "-C", "notdir"),
			want: TarDest{
				Extracts: true,
				Dirs:     []Word{joinedValue(lit("--directory=/ws"), "/ws")},
				Operands: []Word{lit("-C"), lit("notdir")},
			},
		},
		{
			name: "tar create cf does not extract",
			in:   words("cf", "out.tar", "src"),
			want: TarDest{
				Extracts: false,
				Operands: []Word{lit("src")},
			},
		},
		{
			name: "tar -tf does not extract",
			in:   words("-tf", "a.tar"),
			want: TarDest{
				Extracts: false,
			},
		},
		{
			name: "tar old-style missing value sets Unknown",
			in:   words("xCf", "/ws"),
			want: TarDest{
				Extracts: true,
				Dirs:     []Word{lit("/ws")},
				Unknown:  true,
			},
		},
		{
			name: "tar -- -xf stops option parsing",
			in:   words("--", "-xf", "a.tar"),
			want: TarDest{
				Extracts: false,
				Operands: []Word{lit("-xf"), lit("a.tar")},
			},
		},
		{
			name: "tar dynamic old-style op word sets Unknown",
			in:   []Word{expanded("$OPS"), lit("a.tar")},
			want: TarDest{
				Operands: []Word{expanded("$OPS"), lit("a.tar")},
				Unknown:  true,
			},
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			got := ReadTarDest(tc.in)
			if !reflect.DeepEqual(got, tc.want) {
				t.Fatalf("ReadTarDest(%v) =\n  %+v\nwant\n  %+v", tc.in, got, tc.want)
			}
		})
	}
}

func TestReadUnzipDest(t *testing.T) {
	tests := []struct {
		name string
		in   []Word
		want UnzipDest
	}{
		{
			name: "unzip -qod/ws a.zip -x *.md",
			in:   words("-qod/ws", "a.zip", "-x", "*.md"),
			want: UnzipDest{
				Extracts:   true,
				Dirs:       []Word{joinedValue(lit("-qod/ws"), "/ws")},
				Archive:    lit("a.zip"),
				HasArchive: true,
			},
		},
		{
			name: "unzip a.zip -x *.md -d /ws still records -d",
			in:   words("a.zip", "-x", "*.md", "-d", "/ws"),
			want: UnzipDest{
				Extracts:   true,
				Dirs:       []Word{lit("/ws")},
				Archive:    lit("a.zip"),
				HasArchive: true,
			},
		},
		{
			name: "unzip -lv sets Extracts false",
			in:   words("-lv", "a.zip"),
			want: UnzipDest{
				Extracts:   false,
				Archive:    lit("a.zip"),
				HasArchive: true,
			},
		},
		{
			name: "unzip -t -p -Z set Extracts false",
			in:   words("-q", "-t", "a.zip"),
			want: UnzipDest{
				Extracts:   false,
				Archive:    lit("a.zip"),
				HasArchive: true,
			},
		},
		{
			name: "unzip -- -lv treats -lv as Archive and Extracts true",
			in:   words("--", "-lv", "a.zip"),
			want: UnzipDest{
				Extracts:   true,
				Archive:    lit("-lv"),
				HasArchive: true,
			},
		},
		{
			name: "unzip -aa and -P password",
			in:   words("-aa", "-P", "secret", "a.zip"),
			want: UnzipDest{
				Extracts:   true,
				Archive:    lit("a.zip"),
				HasArchive: true,
			},
		},
		{
			name: "unzip missing -d sets Unknown",
			in:   words("a.zip", "-d"),
			want: UnzipDest{
				Extracts:   true,
				Archive:    lit("a.zip"),
				HasArchive: true,
				Unknown:    true,
			},
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			got := ReadUnzipDest(tc.in)
			if !reflect.DeepEqual(got, tc.want) {
				t.Fatalf("ReadUnzipDest(%v) =\n  %+v\nwant\n  %+v", tc.in, got, tc.want)
			}
		})
	}
}

func TestDestAndCurlBoundaryEdges(t *testing.T) {
	t.Run("curl leading --, unknown cluster letters, basename, absolute paths, and unique dirs", func(t *testing.T) {
		got := ReadCurlWrites(words("--", "-o", "out.txt", "https://example.com/a"))
		if len(got.Files) != 0 || got.Unknown {
			t.Fatalf("curl leading -- unexpectedly parsed -o: %+v", got)
		}
		got = ReadCurlWrites(words("-O?", "https://example.com/a.sh"))
		if !got.Unknown || len(got.Files) != 1 || got.Files[0].Text != "a.sh" {
			t.Fatalf("curl unknown cluster -O? lost O output: %+v", got)
		}
		got = ReadCurlWrites(words("-K", "a.cfg", "-K", "b.cfg"))
		if len(got.Dirs) != 1 || got.Dirs[0].Text != "." {
			t.Fatalf("curl repeated -K did not deduplicate Dirs: %+v", got.Dirs)
		}
		if _, ok := curlURLBasename(lit("?q=1")); ok {
			t.Fatal("curlURLBasename(?q=1) should return false")
		}
		for _, abs := range []string{"A:/x", "Z:/x", "a:/x", "z:/x", `C:\x`, "C:/"} {
			if !isCurlAbsolutePath(abs) {
				t.Fatalf("isCurlAbsolutePath(%q) = false, want true", abs)
			}
		}
		for _, rel := range []string{"C:", "@:/x", "[:/x", "`:/x", "{:/x", "C;/x", "C:x", "out.txt"} {
			if isCurlAbsolutePath(rel) {
				t.Fatalf("isCurlAbsolutePath(%q) = true, want false", rel)
			}
		}
		got = ReadCurlWrites(words("--output-dir", "/ws", "-o", "A:/out.txt", "https://example.com/a"))
		if len(got.Files) != 1 || got.Files[0].Text != "A:/out.txt" {
			t.Fatalf("curl Windows absolute path joined with --output-dir: %+v", got.Files)
		}
	})

	t.Run("sed long and short script options and EOF bounds", func(t *testing.T) {
		if got := ReadSedDest(words("--expression", "s/a/b/", "file.txt")); !got.HasScriptOpt || got.Unknown || !reflect.DeepEqual(got.Files, words("file.txt")) {
			t.Fatalf("sed --expression = %+v", got)
		}
		if got := ReadSedDest(words("--expression")); !got.Unknown {
			t.Fatalf("sed dangling --expression = %+v, want Unknown", got)
		}
		if got := ReadSedDest(words("--file", "s.sed", "file.txt")); !got.HasScriptOpt || got.Unknown || !reflect.DeepEqual(got.Files, words("file.txt")) {
			t.Fatalf("sed --file = %+v", got)
		}
		if got := ReadSedDest(words("--line-length", "80", "s/a/b/", "file.txt")); got.HasScriptOpt || got.Unknown || !reflect.DeepEqual(got.Files, words("file.txt")) {
			t.Fatalf("sed --line-length = %+v", got)
		}
		if got := ReadSedDest(words("--line-length")); !got.Unknown {
			t.Fatalf("sed dangling --line-length = %+v, want Unknown", got)
		}
		if got := ReadSedDest(words("-l", "80", "s/a/b/", "file.txt")); got.HasScriptOpt || got.Unknown || !reflect.DeepEqual(got.Files, words("file.txt")) {
			t.Fatalf("sed -l = %+v", got)
		}
		if got := ReadSedDest(words("-f", "s.sed", "file.txt")); !got.HasScriptOpt || got.Unknown || !reflect.DeepEqual(got.Files, words("file.txt")) {
			t.Fatalf("sed -f = %+v", got)
		}
		if got := ReadSedDest(words("-e")); !got.Unknown {
			t.Fatalf("sed dangling -e = %+v, want Unknown", got)
		}
	})

	t.Run("tee, rm, shred, tar, and unzip boundary flags", func(t *testing.T) {
		if got := ReadTeeDest(words("--append", "out.txt")); !got.Append || got.Unknown {
			t.Fatalf("tee --append = %+v", got)
		}
		if got := ReadTeeDest(words("-ia", "out.txt")); !got.Append || got.Unknown {
			t.Fatalf("tee -ia = %+v", got)
		}
		if got := ReadRMDest("rm", words("--recursive", "--force", "dir")); !got.Recursive || !got.Force || got.Unknown {
			t.Fatalf("rm --recursive --force = %+v", got)
		}
		if got := ReadRMDest("rm", words("-Rf", "dir")); !got.Recursive || !got.Force || got.Unknown {
			t.Fatalf("rm -Rf = %+v", got)
		}
		if got := ReadRMDest("shred", words("--force", "a")); !got.Force || got.Unknown {
			t.Fatalf("shred --force = %+v", got)
		}
		if got := ReadRMDest("shred", words("-vf", "a")); !got.Force || got.Unknown {
			t.Fatalf("shred -vf = %+v", got)
		}
		if got := ReadTarDest(words("", "-xf", "a.tar")); !got.Extracts {
			t.Fatalf("tar empty first arg = %+v, want Extracts=true", got)
		}
		if got := ReadTarDest(words("cf", "a.tar", "-Hposix")); got.Extracts {
			t.Fatalf("tar cf -Hposix = %+v, want Extracts=false", got)
		}
		if got := ReadTarDest(words("--", "-xf", "a.tar")); got.Extracts {
			t.Fatalf("tar leading -- = %+v, want Extracts=false", got)
		}
		if got := ReadUnzipDest(words("--", "-d", "out", "a.zip")); len(got.Dirs) != 0 || got.Archive.Text != "-d" {
			t.Fatalf("unzip leading -- = %+v", got)
		}
	})
}
