package main

import (
	"crypto/ed25519"
	"flag"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"
)

const usage = `estmere-plugin-updater: installs and updates the Estmere plugin for Hermes Desktop.

  estmere-plugin-updater [update]          fetch the latest signed release and install it when it is newer (the scheduled command)
  estmere-plugin-updater install --from D  install a release directory (plugin.js, manifest.json, manifest.json.sig) offline
  estmere-plugin-updater verify --from D   verify a release directory without installing
  estmere-plugin-updater status            what is installed, and where
  estmere-plugin-updater schedule          run "update" at login and every 6 hours, as this user (macOS LaunchAgent / Windows scheduled task)
  estmere-plugin-updater unschedule        remove the schedule

flags: --plugins-dir DIR  --base-url URL  --public-key BASE64|FILE  --allow-downgrade
`

func loadKey(flagValue string) (ed25519.PublicKey, error) {
	text := flagValue
	if text == "" {
		text = publicKey
	}
	if text == "" {
		return nil, fmt.Errorf("no public key: this binary was built without one, pass --public-key")
	}
	if raw, err := os.ReadFile(text); err == nil {
		for _, line := range strings.Split(string(raw), "\n") {
			if line = strings.TrimSpace(line); line != "" && !strings.HasPrefix(line, "#") {
				text = line
				break
			}
		}
	}
	if text == "UNSET" {
		return nil, fmt.Errorf("the release public key is UNSET: no release can be verified yet")
	}
	return ParseKey(text)
}

func run(args []string, stdout, stderr *os.File) int {
	cmd := "update"
	if len(args) > 0 && !strings.HasPrefix(args[0], "-") {
		cmd, args = args[0], args[1:]
	}
	fs := flag.NewFlagSet(cmd, flag.ContinueOnError)
	fs.SetOutput(stderr)
	pluginsDir := fs.String("plugins-dir", "", "Hermes desktop-plugins folder (default: from HERMES_HOME or the platform's usual place)")
	baseURL := fs.String("base-url", defaultBaseURL, "where releases are published")
	pub := fs.String("public-key", "", "release public key, base64 or a file holding it (default: the key compiled in)")
	from := fs.String("from", "", "a release directory (install, verify)")
	allowDowngrade := fs.Bool("allow-downgrade", false, "accept an older version (a deliberate rollback)")
	if err := fs.Parse(args); err != nil {
		fmt.Fprint(stderr, usage)
		return 2
	}
	dir := *pluginsDir
	if dir == "" {
		dir = PluginsDir(os.Getenv, defaultOS())
	}
	dir = filepath.Join(dir, pluginID)

	fail := func(err error) int {
		fmt.Fprintln(stderr, "estmere-plugin-updater:", err)
		logLine(dir, "ERROR "+err.Error())
		return 1
	}

	switch cmd {
	case "status":
		have := Installed(dir)
		if have == "" {
			fmt.Fprintf(stdout, "not installed (%s)\n", dir)
		} else {
			fmt.Fprintf(stdout, "estmere %s installed in %s\n", have, dir)
		}
		return 0
	case "schedule":
		exe, err := os.Executable()
		if err != nil {
			return fail(err)
		}
		if err := Schedule(exe, defaultOS()); err != nil {
			return fail(err)
		}
		fmt.Fprintln(stdout, "scheduled: update at login and every 6 hours")
		return 0
	case "unschedule":
		if err := Unschedule(defaultOS()); err != nil {
			return fail(err)
		}
		fmt.Fprintln(stdout, "schedule removed")
		return 0
	case "install", "verify":
		key, err := loadKey(*pub)
		if err != nil {
			return fail(err)
		}
		if *from == "" {
			return fail(fmt.Errorf("%s needs --from <release directory>", cmd))
		}
		rel, err := ReadReleaseDir(*from, key)
		if err != nil {
			return fail(err)
		}
		if cmd == "verify" {
			fmt.Fprintf(stdout, "OK: estmere %s, %d bytes, sha256 %s\n", rel.Manifest.Version, rel.Manifest.Size, rel.Manifest.Sha256)
			return 0
		}
		msg, err := Install(dir, rel, *allowDowngrade, time.Now())
		if err != nil {
			return fail(err)
		}
		fmt.Fprintln(stdout, msg)
		logLine(dir, msg)
		return 0
	case "update":
		key, err := loadKey(*pub)
		if err != nil {
			return fail(err)
		}
		rel, err := NewFetcher(*baseURL).Fetch(key)
		if err != nil {
			return fail(err)
		}
		msg, err := Install(dir, rel, *allowDowngrade, time.Now())
		if err != nil {
			return fail(err)
		}
		fmt.Fprintln(stdout, msg)
		logLine(dir, msg)
		return 0
	}
	fmt.Fprint(stderr, usage)
	return 2
}

// logLine appends one line to <plugin dir>/.update.log (kept under 100 KB).
func logLine(dir, line string) {
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return
	}
	path := filepath.Join(dir, ".update.log")
	if info, err := os.Stat(path); err == nil && info.Size() > 100<<10 {
		os.Remove(path)
	}
	f, err := os.OpenFile(path, os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o644)
	if err != nil {
		return
	}
	defer f.Close()
	fmt.Fprintf(f, "%s %s\n", time.Now().UTC().Format(time.RFC3339), line)
}

func main() { os.Exit(run(os.Args[1:], os.Stdout, os.Stderr)) }
