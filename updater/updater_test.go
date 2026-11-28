package main

import (
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// release builds a signed release the way release/sign.mjs does: ed25519 over the exact manifest bytes.
func release(t *testing.T, priv ed25519.PrivateKey, version string, plugin []byte) (manifest []byte, sig string) {
	t.Helper()
	sum := sha256.Sum256(plugin)
	m := map[string]any{"channel": "stable", "created": "2026-11-28T00:00:00Z", "file": "plugin.js", "format": 1, "id": "estmere", "sha256": hex.EncodeToString(sum[:]), "size": len(plugin), "version": version}
	b, _ := json.MarshalIndent(m, "", "  ")
	b = append(b, '\n')
	return b, base64.StdEncoding.EncodeToString(ed25519.Sign(priv, b))
}

func keys(t *testing.T) (ed25519.PublicKey, ed25519.PrivateKey) {
	t.Helper()
	pub, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	return pub, priv
}

func serve(t *testing.T, files map[string][]byte) *httptest.Server {
	t.Helper()
	return httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, ok := files[strings.TrimPrefix(r.URL.Path, "/")]
		if !ok {
			http.NotFound(w, r)
			return
		}
		w.Write(body)
	}))
}

func TestVerifyRejectsEverythingUnsigned(t *testing.T) {
	pub, priv := keys(t)
	otherPub, _ := keys(t)
	plugin := []byte("export const VERSION = '1.0.0'")
	manifest, sig := release(t, priv, "1.0.0", plugin)

	if _, err := VerifyRelease(pub, manifest, sig, plugin); err != nil {
		t.Fatalf("a good release must verify: %v", err)
	}
	cases := map[string]func() error{
		"wrong key":       func() error { _, e := VerifyRelease(otherPub, manifest, sig, plugin); return e },
		"tampered plugin": func() error { _, e := VerifyRelease(pub, manifest, sig, append([]byte("x"), plugin[1:]...)); return e },
		"longer plugin":   func() error { _, e := VerifyRelease(pub, manifest, sig, append(plugin, '!')); return e },
		"tampered manifest": func() error {
			_, e := VerifyRelease(pub, []byte(strings.Replace(string(manifest), "1.0.0", "9.0.0", 1)), sig, plugin)
			return e
		},
		"empty signature":   func() error { _, e := VerifyRelease(pub, manifest, "", plugin); return e },
		"garbage signature": func() error { _, e := VerifyRelease(pub, manifest, "!!!", plugin); return e },
	}
	for name, f := range cases {
		if f() == nil {
			t.Errorf("%s: accepted", name)
		}
	}
	// A manifest naming another file or id, even correctly signed, is refused.
	for _, edit := range []string{`"file": "evil.js"`, `"id": "other"`} {
		bad := []byte(strings.Replace(string(manifest), map[string]string{`"file": "evil.js"`: `"file": "plugin.js"`, `"id": "other"`: `"id": "estmere"`}[edit], edit, 1))
		badSig := base64.StdEncoding.EncodeToString(ed25519.Sign(ed25519.PrivateKey(priv), bad))
		if _, err := VerifyRelease(pub, bad, badSig, plugin); err == nil {
			t.Errorf("signed manifest with %s accepted", edit)
		}
	}
}

func TestVersionOrder(t *testing.T) {
	for _, c := range []struct {
		a, b string
		want int
	}{{"0.1.0", "0.1.0", 0}, {"0.1.1", "0.1.0", 1}, {"0.2.0", "0.10.0", -1}, {"1.0.0", "0.99.99", 1}} {
		got, err := CompareVersions(c.a, c.b)
		if err != nil || got != c.want {
			t.Errorf("%s vs %s = %d, %v", c.a, c.b, got, err)
		}
	}
	if _, err := CompareVersions("1.0", "1.0.0"); err == nil {
		t.Error("a malformed version must be an error")
	}
}

func TestUpdateFlow(t *testing.T) {
	pub, priv := keys(t)
	v1, v2 := []byte("export const VERSION='0.1.0'"), []byte("export const VERSION='0.2.0'")
	m1, s1 := release(t, priv, "0.1.0", v1)
	m2, s2 := release(t, priv, "0.2.0", v2)
	dir := filepath.Join(t.TempDir(), "estmere")
	now := time.Date(2026, 11, 28, 0, 0, 0, 0, time.UTC)

	srv := serve(t, map[string][]byte{"manifest.json": m1, "manifest.json.sig": []byte(s1), "plugin.js": v1})
	rel, err := NewFetcher(srv.URL).Fetch(pub)
	if err != nil {
		t.Fatal(err)
	}
	if msg, err := Install(dir, rel, false, now); err != nil || !strings.Contains(msg, "installed estmere 0.1.0") {
		t.Fatalf("%q %v", msg, err)
	}
	srv.Close()
	if got, _ := os.ReadFile(filepath.Join(dir, "plugin.js")); string(got) != string(v1) {
		t.Fatal("plugin.js is not the release")
	}
	if Installed(dir) != "0.1.0" {
		t.Fatal("state not recorded")
	}

	// Same version again: nothing to do.
	if msg, _ := Install(dir, rel, false, now); !strings.Contains(msg, "already installed") {
		t.Fatalf("%q", msg)
	}

	// An update replaces the file in place.
	srv = serve(t, map[string][]byte{"manifest.json": m2, "manifest.json.sig": []byte(s2), "plugin.js": v2})
	defer srv.Close()
	rel2, err := NewFetcher(srv.URL).Fetch(pub)
	if err != nil {
		t.Fatal(err)
	}
	if msg, err := Install(dir, rel2, false, now); err != nil || !strings.Contains(msg, "0.1.0 -> 0.2.0") {
		t.Fatalf("%q %v", msg, err)
	}
	if got, _ := os.ReadFile(filepath.Join(dir, "plugin.js")); string(got) != string(v2) {
		t.Fatal("not updated")
	}

	// A rollback to an older, validly signed release is refused unless asked for.
	if _, err := Install(dir, rel, false, now); err == nil {
		t.Fatal("a downgrade was accepted without --allow-downgrade")
	}
	if _, err := Install(dir, rel, true, now); err != nil {
		t.Fatalf("an explicit rollback failed: %v", err)
	}
	if entries, _ := os.ReadDir(dir); len(entries) != 2 && !hasOnly(entries, "plugin.js", stateFile) {
		t.Fatalf("stray files left behind: %v", entries)
	}
}

func hasOnly(entries []os.DirEntry, names ...string) bool {
	for _, e := range entries {
		ok := false
		for _, n := range names {
			ok = ok || e.Name() == n
		}
		if !ok {
			return false
		}
	}
	return true
}

func TestServerCannotInstallAnythingUnsigned(t *testing.T) {
	pub, priv := keys(t)
	_, attacker := keys(t)
	plugin := []byte("good")
	evil := []byte("evil")
	m, s := release(t, priv, "0.1.0", plugin)
	em, es := release(t, attacker, "0.2.0", evil)
	dir := filepath.Join(t.TempDir(), "estmere")

	cases := map[string]map[string][]byte{
		"swapped plugin bytes":   {"manifest.json": m, "manifest.json.sig": []byte(s), "plugin.js": evil},
		"attacker-signed":        {"manifest.json": em, "manifest.json.sig": []byte(es), "plugin.js": evil},
		"signature of another":   {"manifest.json": em, "manifest.json.sig": []byte(s), "plugin.js": evil},
		"missing signature file": {"manifest.json": m, "plugin.js": plugin},
	}
	for name, files := range cases {
		srv := serve(t, files)
		if rel, err := NewFetcher(srv.URL).Fetch(pub); err == nil {
			t.Errorf("%s: accepted %v", name, rel.Manifest.Version)
		}
		srv.Close()
	}
	if _, err := os.Stat(filepath.Join(dir, "plugin.js")); err == nil {
		t.Fatal("something was installed")
	}
}

func TestNoPluginByteIsRequestedBeforeTheManifestVerifies(t *testing.T) {
	pub, _ := keys(t)
	_, attacker := keys(t)
	m, s := release(t, attacker, "0.1.0", []byte("x"))
	hits := []string{}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits = append(hits, r.URL.Path)
		switch r.URL.Path {
		case "/manifest.json":
			w.Write(m)
		case "/manifest.json.sig":
			w.Write([]byte(s))
		default:
			w.Write([]byte("x"))
		}
	}))
	defer srv.Close()
	if _, err := NewFetcher(srv.URL).Fetch(pub); err == nil {
		t.Fatal("accepted")
	}
	for _, h := range hits {
		if h == "/plugin.js" {
			t.Fatal("plugin.js was downloaded for an unverified manifest")
		}
	}
}

func TestFetchRefusesPlainHTTPAwayFromLoopbackAndOversizeBodies(t *testing.T) {
	pub, _ := keys(t)
	if _, err := NewFetcher("http://example.com/releases").Fetch(pub); err == nil || !strings.Contains(err.Error(), "https") {
		t.Fatalf("plain http accepted: %v", err)
	}
	srv := serve(t, map[string][]byte{"manifest.json": []byte(strings.Repeat("a", maxManifestSize+10))})
	defer srv.Close()
	if _, err := NewFetcher(srv.URL).Fetch(pub); err == nil || !strings.Contains(err.Error(), "larger than") {
		t.Fatalf("oversize accepted: %v", err)
	}
}

func TestInstallLeavesADevelopmentSymlinkAlone(t *testing.T) {
	pub, priv := keys(t)
	plugin := []byte("p")
	m, s := release(t, priv, "0.1.0", plugin)
	rel, err := VerifyRelease(pub, m, s, plugin)
	if err != nil {
		t.Fatal(err)
	}
	dir := filepath.Join(t.TempDir(), "estmere")
	os.MkdirAll(dir, 0o755)
	src := filepath.Join(t.TempDir(), "dev.js")
	os.WriteFile(src, []byte("dev"), 0o644)
	os.Symlink(src, filepath.Join(dir, "plugin.js"))
	if _, err := Install(dir, rel, false, time.Now()); err == nil {
		t.Fatal("replaced a symlinked dev plugin")
	}
	if got, _ := os.ReadFile(src); string(got) != "dev" {
		t.Fatal("the dev checkout was modified")
	}
}

func TestPluginsDir(t *testing.T) {
	env := func(m map[string]string) func(string) string { return func(k string) string { return m[k] } }
	if got := PluginsDir(env(map[string]string{"HOME": "/Users/a"}), "darwin"); got != filepath.Join("/Users/a", ".hermes", "desktop-plugins") {
		t.Error(got)
	}
	if got := PluginsDir(env(map[string]string{"LOCALAPPDATA": `C:\Users\a\AppData\Local`}), "windows"); got != filepath.Join(`C:\Users\a\AppData\Local`, "hermes", "desktop-plugins") {
		t.Error(got)
	}
	if got := PluginsDir(env(map[string]string{"HERMES_HOME": "/h", "HOME": "/x"}), "darwin"); got != filepath.Join("/h", "desktop-plugins") {
		t.Error(got)
	}
}

func TestScheduleDefinitionsRunAsThePersonWithoutElevation(t *testing.T) {
	plist := LaunchAgentPlist("/Users/a/bin/estmere-plugin-updater", "/Users/a/Library/Logs/x.log")
	for _, want := range []string{"RunAtLoad", "<integer>21600</integer>", "<string>update</string>", launchLabel} {
		if !strings.Contains(plist, want) {
			t.Errorf("plist lacks %s", want)
		}
	}
	for _, c := range WindowsTaskCommands(`C:\Users\a\estmere-plugin-updater.exe`) {
		joined := strings.Join(c, " ")
		if strings.Contains(joined, "SYSTEM") || strings.Contains(joined, "HIGHEST") || !strings.Contains(joined, "LIMITED") {
			t.Errorf("elevated task: %s", joined)
		}
	}
}

func TestCLIInstallAndVerifyFromADirectory(t *testing.T) {
	pub, priv := keys(t)
	plugin := []byte("export const VERSION='0.3.0'")
	m, s := release(t, priv, "0.3.0", plugin)
	rel := t.TempDir()
	os.WriteFile(filepath.Join(rel, "plugin.js"), plugin, 0o644)
	os.WriteFile(filepath.Join(rel, "manifest.json"), m, 0o644)
	os.WriteFile(filepath.Join(rel, "manifest.json.sig"), []byte(s+"\n"), 0o644)
	plugins := t.TempDir()
	null, _ := os.OpenFile(os.DevNull, os.O_WRONLY, 0)
	key := base64.StdEncoding.EncodeToString(pub)

	if code := run([]string{"verify", "--from", rel, "--public-key", key}, null, null); code != 0 {
		t.Fatalf("verify exit %d", code)
	}
	if code := run([]string{"install", "--from", rel, "--public-key", key, "--plugins-dir", plugins}, null, null); code != 0 {
		t.Fatalf("install exit %d", code)
	}
	if got, _ := os.ReadFile(filepath.Join(plugins, "estmere", "plugin.js")); string(got) != string(plugin) {
		t.Fatal("not installed")
	}
	otherPub, _ := keys(t)
	if code := run([]string{"verify", "--from", rel, "--public-key", base64.StdEncoding.EncodeToString(otherPub)}, null, null); code == 0 {
		t.Fatal("verified with the wrong key")
	}
	if code := run([]string{"update", "--plugins-dir", plugins}, null, null); code == 0 {
		t.Fatal("a binary without a key must refuse to update")
	}
}
