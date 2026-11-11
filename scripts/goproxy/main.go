// Command goproxy writes a file-based Go module proxy for one tagged version of core-platform's Go module, so a
// release rehearsal can `go get` it with GOPROXY=file://<dir> before anything is pushed (feature 008, research R17).
// It builds the same zip a public proxy would from the tag, using golang.org/x/mod/zip.CreateFromVCS.
//
// It lives in its own module so golang.org/x/mod never becomes a dependency of the published go/ module.
//
// Usage: go run . -repo <git checkout> -tag go/v1.2.3 -out <dir>
package main

import (
	"encoding/json"
	"flag"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"

	"golang.org/x/mod/module"
	"golang.org/x/mod/semver"
	"golang.org/x/mod/zip"
)

const modulePath = "github.com/avrik-ai/core-platform/go"

func main() {
	repo := flag.String("repo", ".", "the git checkout holding the tag")
	tag := flag.String("tag", "", "the tag, such as go/v1.2.3")
	out := flag.String("out", "", "the proxy directory to write into")
	path := flag.String("module", modulePath, "the module path")
	flag.Parse()
	if err := run(*repo, *tag, *out, *path); err != nil {
		fmt.Fprintln(os.Stderr, "goproxy:", err)
		os.Exit(1)
	}
}

func run(repo, tag, out, path string) error {
	if tag == "" || out == "" {
		return fmt.Errorf("-tag and -out are required")
	}
	version, err := versionOf(tag)
	if err != nil {
		return err
	}
	escaped, err := module.EscapePath(path)
	if err != nil {
		return err
	}
	dir := filepath.Join(out, escaped, "@v")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return err
	}
	mv := module.Version{Path: path, Version: version}
	zipFile, err := os.Create(filepath.Join(dir, version+".zip"))
	if err != nil {
		return err
	}
	if err := zip.CreateFromVCS(zipFile, mv, repo, tag, "go"); err != nil {
		zipFile.Close()
		return err
	}
	if err := zipFile.Close(); err != nil {
		return err
	}
	goMod, err := exec.Command("git", "-C", repo, "show", tag+":go/go.mod").Output()
	if err != nil {
		return fmt.Errorf("reading go.mod at %s: %w", tag, err)
	}
	if err := os.WriteFile(filepath.Join(dir, version+".mod"), goMod, 0o644); err != nil {
		return err
	}
	when, err := exec.Command("git", "-C", repo, "log", "-1", "--format=%cI", tag).Output()
	if err != nil {
		return err
	}
	created, err := time.Parse(time.RFC3339, strings.TrimSpace(string(when)))
	if err != nil {
		return err
	}
	info, _ := json.Marshal(map[string]string{"Version": version, "Time": created.UTC().Format(time.RFC3339)})
	if err := os.WriteFile(filepath.Join(dir, version+".info"), info, 0o644); err != nil {
		return err
	}
	return appendVersion(filepath.Join(dir, "list"), version)
}

// versionOf turns "go/v1.2.3" into "v1.2.3".
func versionOf(tag string) (string, error) {
	version := strings.TrimPrefix(tag, "go/")
	if version == tag || !strings.HasPrefix(version, "v") {
		return "", fmt.Errorf("tag %q isn't go/vX.Y.Z", tag)
	}
	if semver.Canonical(version) != version {
		return "", fmt.Errorf("tag %q isn't a full semantic version, go/vX.Y.Z", tag)
	}
	return version, nil
}

func appendVersion(list, version string) error {
	existing, _ := os.ReadFile(list)
	for _, line := range strings.Split(string(existing), "\n") {
		if line == version {
			return nil
		}
	}
	return os.WriteFile(list, append(existing, []byte(version+"\n")...), 0o644)
}
