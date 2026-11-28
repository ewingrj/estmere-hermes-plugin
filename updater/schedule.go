package main

import (
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
)

const (
	launchLabel = "com.estmere.hermes-plugin-updater"
	taskName    = "Estmere Hermes Plugin Update"
)

// LaunchAgentPlist is the macOS per-user LaunchAgent: run "update" when the user logs in and every 6 hours. A per-user agent needs no administrator rights and runs only as that person.
func LaunchAgentPlist(exe, logPath string) string {
	return fmt.Sprintf(`<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>%s</string>
  <key>ProgramArguments</key><array><string>%s</string><string>update</string></array>
  <key>RunAtLoad</key><true/>
  <key>StartInterval</key><integer>21600</integer>
  <key>ProcessType</key><string>Background</string>
  <key>StandardOutPath</key><string>%s</string>
  <key>StandardErrorPath</key><string>%s</string>
</dict>
</plist>
`, launchLabel, xmlEscape(exe), xmlEscape(logPath), xmlEscape(logPath))
}

func xmlEscape(s string) string {
	r := []rune{}
	for _, c := range s {
		switch c {
		case '&':
			r = append(r, []rune("&amp;")...)
		case '<':
			r = append(r, []rune("&lt;")...)
		case '>':
			r = append(r, []rune("&gt;")...)
		default:
			r = append(r, c)
		}
	}
	return string(r)
}

// WindowsTaskCommands are the two schtasks calls for the per-user schedule (no /RU SYSTEM, no /RL HIGHEST: it runs as the person, limited): at logon, and every 6 hours.
func WindowsTaskCommands(exe string) [][]string {
	run := `"` + exe + `" update`
	return [][]string{
		{"schtasks", "/Create", "/F", "/TN", taskName + " (logon)", "/SC", "ONLOGON", "/RL", "LIMITED", "/TR", run},
		{"schtasks", "/Create", "/F", "/TN", taskName + " (6h)", "/SC", "HOURLY", "/MO", "6", "/RL", "LIMITED", "/TR", run},
	}
}

func Schedule(exe, goos string) error {
	switch goos {
	case "darwin":
		home, err := os.UserHomeDir()
		if err != nil {
			return err
		}
		agents := filepath.Join(home, "Library", "LaunchAgents")
		if err := os.MkdirAll(agents, 0o755); err != nil {
			return err
		}
		plist := filepath.Join(agents, launchLabel+".plist")
		if err := os.WriteFile(plist, []byte(LaunchAgentPlist(exe, filepath.Join(home, "Library", "Logs", "estmere-hermes-plugin-updater.log"))), 0o644); err != nil {
			return err
		}
		domain := "gui/" + strconv.Itoa(os.Getuid())
		exec.Command("launchctl", "bootout", domain+"/"+launchLabel).Run() // fine when it was not loaded
		if out, err := exec.Command("launchctl", "bootstrap", domain, plist).CombinedOutput(); err != nil {
			return fmt.Errorf("launchctl bootstrap: %v: %s", err, out)
		}
		return nil
	case "windows":
		for _, c := range WindowsTaskCommands(exe) {
			if out, err := exec.Command(c[0], c[1:]...).CombinedOutput(); err != nil {
				return fmt.Errorf("schtasks: %v: %s", err, out)
			}
		}
		return nil
	}
	return errors.New("scheduling is supported on macOS and Windows only")
}

func Unschedule(goos string) error {
	switch goos {
	case "darwin":
		home, _ := os.UserHomeDir()
		exec.Command("launchctl", "bootout", "gui/"+strconv.Itoa(os.Getuid())+"/"+launchLabel).Run()
		return os.Remove(filepath.Join(home, "Library", "LaunchAgents", launchLabel+".plist"))
	case "windows":
		for _, n := range []string{" (logon)", " (6h)"} {
			exec.Command("schtasks", "/Delete", "/F", "/TN", taskName+n).Run()
		}
		return nil
	}
	return errors.New("scheduling is supported on macOS and Windows only")
}
