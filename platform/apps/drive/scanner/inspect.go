// Private single-job scanner. Only raw input and length cross the service
// boundary. Nothing about the folder, filename, file id or user is needed.
package main

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"os"
	"os/exec"
	"strconv"
	"strings"
	"sync/atomic"
	"time"
)

const maxFile = 512 << 20
const maxDatabaseAge = "3"

var busy atomic.Bool

func serve(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if r.Method == "GET" && r.URL.Path == "/health" {
		w.WriteHeader(200)
		return
	}
	if r.Method != "POST" || r.URL.Path != "/scan" || r.Header.Get("Content-Type") != "application/octet-stream" {
		w.WriteHeader(404)
		return
	}
	n, err := strconv.ParseInt(r.Header.Get("X-Files-Length"), 10, 64)
	if err != nil || n < 1 || n > maxFile || n != r.ContentLength || r.Header.Get("Content-Encoding") != "" {
		w.WriteHeader(413)
		return
	}
	if !busy.CompareAndSwap(false, true) {
		w.WriteHeader(503)
		return
	}
	defer busy.Store(false)
	dir, err := os.MkdirTemp("", "check-")
	if err != nil {
		w.WriteHeader(503)
		return
	}
	defer os.RemoveAll(dir)
	path := dir + "/data"
	f, err := os.OpenFile(path, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if err != nil {
		w.WriteHeader(503)
		return
	}
	copied, err := io.Copy(f, io.LimitReader(r.Body, n+1))
	if closeErr := f.Close(); err != nil || closeErr != nil || copied != n {
		w.WriteHeader(400)
		return
	}

	// The external deadline kills the process. A built-in scan time limit
	// alone can cause the engine to report uninspected files as clean.
	ctx, cancel := context.WithTimeout(r.Context(), 72*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, "/usr/bin/clamscan",
		"--official-db-only=yes", "--fail-if-cvd-older-than="+maxDatabaseAge,
		"--no-summary", "--tempdir="+dir, "--max-scantime=0",
		"--alert-exceeds-max=yes", "--alert-encrypted=yes", "--alert-broken=yes",
		"--max-filesize=513M", "--max-scansize=1536M", "--max-recursion=20",
		"--max-files=50000", path)
	result, err := cmd.CombinedOutput()
	verdict := ""
	switch {
	case ctx.Err() != nil || cmd.ProcessState == nil:
	case err == nil && strings.TrimSpace(string(result)) == path+": OK":
		verdict = "clean"
	case cmd.ProcessState.ExitCode() == 1 && strings.Contains(string(result), " FOUND"):
		verdict = "blocked"
	}
	if verdict == "" {
		w.WriteHeader(503)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]any{"bytes": n, "verdict": verdict})
}

func main() {
	server := http.Server{Addr: ":8080", Handler: http.HandlerFunc(serve), ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 60 * time.Second, WriteTimeout: 94 * time.Second, IdleTimeout: 20 * time.Second, MaxHeaderBytes: 8192}
	if server.ListenAndServe() != nil {
		os.Exit(1)
	}
}
