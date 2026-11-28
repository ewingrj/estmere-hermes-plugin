// Package main is the Estmere plugin updater: one small Go program for macOS and Windows (standard library only).
//
// It installs and updates the `estmere` Hermes Desktop plugin by writing %LOCALAPPDATA%\hermes\desktop-plugins\estmere\plugin.js (Windows) or
// ~/.hermes/desktop-plugins/estmere/plugin.js (macOS). Hermes Desktop watches that folder and hot-reloads the plugin when the file changes, so an update applies the
// moment the file is replaced. A plugin cannot update itself (it cannot write files), and the server cannot push code to the Desktop, so this runs on the person's own
// computer, as that person, with no administrator rights.
//
// Trust: it accepts only a plugin.js whose sha256 and size are named in a manifest.json carrying a valid ed25519 signature from the key compiled into this binary
// (-ldflags "-X main.publicKey=<base64>") or given with --public-key. A release without that signature is never installed, whoever serves it.
package main

import (
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"strconv"
	"strings"
	"time"
)

const (
	pluginID        = "estmere"
	pluginFile      = "plugin.js"
	stateFile       = ".estmere-release.json"
	manifestFormat  = 1
	maxManifestSize = 64 << 10
	maxPluginSize   = 4 << 20
)

// defaultBaseURL is where releases are published: the assets of the latest GitHub release of the public plugin repository.
const defaultBaseURL = "https://github.com/ewingrj/estmere-hermes-plugin/releases/latest/download"

// publicKey is the release verification key (base64, 32 bytes), set at build time. Empty means the binary refuses to install anything unless --public-key is given.
var publicKey = ""

var versionRe = regexp.MustCompile(`^(\d+)\.(\d+)\.(\d+)$`)

// Manifest is manifest.json: what a release is. The signature covers the exact bytes of the file.
type Manifest struct {
	Channel  string `json:"channel"`
	Created  string `json:"created"`
	File     string `json:"file"`
	Format   int    `json:"format"`
	ID       string `json:"id"`
	Sha256   string `json:"sha256"`
	Size     int    `json:"size"`
	Version  string `json:"version"`
	Requires struct {
		HermesDesktop string `json:"hermes_desktop"`
	} `json:"requires"`
}

// Release is a verified release: the manifest and the plugin bytes it vouches for.
type Release struct {
	Manifest Manifest
	Plugin   []byte
}

// ParseKey reads a 32-byte ed25519 public key from base64.
func ParseKey(text string) (ed25519.PublicKey, error) {
	raw, err := base64.StdEncoding.DecodeString(strings.TrimSpace(text))
	if err != nil || len(raw) != ed25519.PublicKeySize {
		return nil, errors.New("the public key must be 32 bytes, base64")
	}
	return ed25519.PublicKey(raw), nil
}

// CompareVersions returns -1, 0 or 1 for a<b, a==b, a>b. Both must be x.y.z.
func CompareVersions(a, b string) (int, error) {
	ma, mb := versionRe.FindStringSubmatch(a), versionRe.FindStringSubmatch(b)
	if ma == nil || mb == nil {
		return 0, fmt.Errorf("bad version %q or %q", a, b)
	}
	for i := 1; i <= 3; i++ {
		x, _ := strconv.Atoi(ma[i])
		y, _ := strconv.Atoi(mb[i])
		if x != y {
			if x < y {
				return -1, nil
			}
			return 1, nil
		}
	}
	return 0, nil
}

// VerifyManifest checks the signature over the manifest's exact bytes, then the manifest's own claims. Nothing is downloaded on an unverified manifest's say-so.
func VerifyManifest(key ed25519.PublicKey, manifestBytes []byte, signatureBase64 string) (*Manifest, error) {
	sig, err := base64.StdEncoding.DecodeString(strings.TrimSpace(signatureBase64))
	if err != nil || len(sig) != ed25519.SignatureSize || !ed25519.Verify(key, manifestBytes, sig) {
		return nil, errors.New("the manifest signature does not verify: release rejected")
	}
	var m Manifest
	if err := json.Unmarshal(manifestBytes, &m); err != nil {
		return nil, fmt.Errorf("manifest is not valid JSON: %w", err)
	}
	switch {
	case m.Format != manifestFormat || m.ID != pluginID:
		return nil, errors.New("not an estmere manifest of this format")
	case m.File != pluginFile:
		return nil, errors.New("the manifest names a file other than plugin.js")
	case versionRe.FindString(m.Version) == "":
		return nil, errors.New("the manifest version is not x.y.z")
	case m.Size <= 0 || m.Size > maxPluginSize:
		return nil, errors.New("the manifest size is out of range")
	}
	return &m, nil
}

// VerifyRelease is VerifyManifest plus the plugin bytes against the manifest (size, then sha256). Any failure is an error and nothing is returned.
func VerifyRelease(key ed25519.PublicKey, manifestBytes []byte, signatureBase64 string, plugin []byte) (*Release, error) {
	m, err := VerifyManifest(key, manifestBytes, signatureBase64)
	if err != nil {
		return nil, err
	}
	if len(plugin) != m.Size {
		return nil, errors.New("plugin.js size differs from the manifest")
	}
	sum := sha256.Sum256(plugin)
	if hex.EncodeToString(sum[:]) != strings.ToLower(m.Sha256) {
		return nil, errors.New("plugin.js sha256 differs from the manifest")
	}
	return &Release{Manifest: *m, Plugin: plugin}, nil
}

// PluginsDir is where Hermes Desktop looks for desktop plugins: <HERMES_HOME>/desktop-plugins, with HERMES_HOME defaulting per platform.
func PluginsDir(env func(string) string, goos string) string {
	if home := env("HERMES_HOME"); home != "" {
		return filepath.Join(home, "desktop-plugins")
	}
	if goos == "windows" {
		return filepath.Join(env("LOCALAPPDATA"), "hermes", "desktop-plugins")
	}
	return filepath.Join(env("HOME"), ".hermes", "desktop-plugins")
}

type state struct {
	Version string `json:"version"`
	Sha256  string `json:"sha256"`
	At      string `json:"installed_at"`
}

// Installed reports the version recorded by the last install in dir ("" when none).
func Installed(dir string) string {
	raw, err := os.ReadFile(filepath.Join(dir, stateFile))
	if err != nil {
		return ""
	}
	var s state
	if json.Unmarshal(raw, &s) != nil || versionRe.FindString(s.Version) == "" {
		return ""
	}
	return s.Version
}

// Install writes a verified release into dir: plugin.js replaced atomically (staged beside it, then renamed), then the state file. It refuses a version that is not
// newer than the installed one unless allowDowngrade is set (a rollback is an explicit act: publish a higher version, or run with --allow-downgrade).
func Install(dir string, rel *Release, allowDowngrade bool, now time.Time) (string, error) {
	have := Installed(dir)
	if have != "" {
		cmp, err := CompareVersions(rel.Manifest.Version, have)
		if err != nil {
			return "", err
		}
		if cmp == 0 {
			return fmt.Sprintf("estmere %s is already installed", have), nil
		}
		if cmp < 0 && !allowDowngrade {
			return "", fmt.Errorf("release %s is older than the installed %s: refused (rollbacks need --allow-downgrade)", rel.Manifest.Version, have)
		}
	}
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return "", err
	}
	target := filepath.Join(dir, pluginFile)
	if info, err := os.Lstat(target); err == nil && info.Mode()&os.ModeSymlink != 0 {
		return "", errors.New("plugin.js is a symlink (a development checkout): not touching it")
	}
	staged := filepath.Join(dir, ".plugin.js.new")
	f, err := os.OpenFile(staged, os.O_WRONLY|os.O_CREATE|os.O_TRUNC, 0o644)
	if err != nil {
		return "", err
	}
	if _, err := f.Write(rel.Plugin); err != nil {
		f.Close()
		return "", err
	}
	if err := f.Sync(); err != nil {
		f.Close()
		return "", err
	}
	if err := f.Close(); err != nil {
		return "", err
	}
	// Desktop may be reading the file while it is replaced (Windows refuses a rename onto an open file): a few short retries.
	var renameErr error
	for i := 0; i < 8; i++ {
		if renameErr = os.Rename(staged, target); renameErr == nil {
			break
		}
		time.Sleep(250 * time.Millisecond)
	}
	if renameErr != nil {
		os.Remove(staged)
		return "", renameErr
	}
	st, _ := json.MarshalIndent(state{Version: rel.Manifest.Version, Sha256: rel.Manifest.Sha256, At: now.UTC().Format(time.RFC3339)}, "", "  ")
	if err := os.WriteFile(filepath.Join(dir, stateFile), append(st, '\n'), 0o644); err != nil {
		return "", err
	}
	if have == "" {
		return fmt.Sprintf("installed estmere %s", rel.Manifest.Version), nil
	}
	return fmt.Sprintf("updated estmere %s -> %s", have, rel.Manifest.Version), nil
}

// Fetcher downloads release files: https only (a test server may use http on loopback), bounded, with a short timeout.
type Fetcher struct {
	Client *http.Client
	Base   string
}

func NewFetcher(base string) *Fetcher {
	return &Fetcher{
		Base: strings.TrimRight(base, "/"),
		Client: &http.Client{
			Timeout: 60 * time.Second,
			CheckRedirect: func(req *http.Request, via []*http.Request) error {
				if len(via) >= 5 {
					return errors.New("too many redirects")
				}
				if req.URL.Scheme != "https" && !isLoopback(req.URL) {
					return errors.New("a redirect to a non-https address is refused")
				}
				return nil
			},
		},
	}
}

func isLoopback(u *url.URL) bool {
	h := u.Hostname()
	return h == "127.0.0.1" || h == "localhost" || h == "::1"
}

func (f *Fetcher) get(name string, limit int64) ([]byte, error) {
	u, err := url.Parse(f.Base + "/" + name)
	if err != nil {
		return nil, err
	}
	if u.Scheme != "https" && !isLoopback(u) {
		return nil, errors.New("the release URL must be https")
	}
	resp, err := f.Client.Get(u.String())
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("%s: HTTP %d", name, resp.StatusCode)
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, limit+1))
	if err != nil {
		return nil, err
	}
	if int64(len(body)) > limit {
		return nil, fmt.Errorf("%s is larger than %d bytes: refused", name, limit)
	}
	return body, nil
}

// Fetch downloads and verifies the latest release.
func (f *Fetcher) Fetch(key ed25519.PublicKey) (*Release, error) {
	manifest, err := f.get("manifest.json", maxManifestSize)
	if err != nil {
		return nil, err
	}
	sig, err := f.get("manifest.json.sig", 1024)
	if err != nil {
		return nil, err
	}
	m, err := VerifyManifest(key, manifest, string(sig))
	if err != nil {
		return nil, err
	}
	plugin, err := f.get(pluginFile, int64(m.Size))
	if err != nil {
		return nil, err
	}
	return VerifyRelease(key, manifest, string(sig), plugin)
}

// ReadReleaseDir reads a release directory (plugin.js, manifest.json, manifest.json.sig) for an offline install, and verifies it.
func ReadReleaseDir(dir string, key ed25519.PublicKey) (*Release, error) {
	manifest, err := os.ReadFile(filepath.Join(dir, "manifest.json"))
	if err != nil {
		return nil, err
	}
	sig, err := os.ReadFile(filepath.Join(dir, "manifest.json.sig"))
	if err != nil {
		return nil, err
	}
	plugin, err := os.ReadFile(filepath.Join(dir, pluginFile))
	if err != nil {
		return nil, err
	}
	return VerifyRelease(key, manifest, string(sig), plugin)
}

func defaultOS() string { return runtime.GOOS }
