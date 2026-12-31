//go:build windows

package main

import (
	"bytes"
	"encoding/json"
	"testing"
)

func TestBoundKey(t *testing.T) {
	r := request{Op: "protect", Group: "demo|https://example.com/v1", Key: "sample-for-tests"}
	s := run(r)
	raw, _ := json.Marshal(s)
	if s["ok"] != true || bytes.Contains(raw, []byte(r.Key)) {
		t.Fatal("unexpected cleartext or encryption failure")
	}
	req := request{Op: "unprotect", Group: r.Group, Sealed: s["sealed"].(string)}
	if run(req)["key"] != r.Key {
		t.Fatal("round trip failed")
	}
	req.Group = "other"
	if run(req)["error"] != "seal" {
		t.Fatal("cross-channel key use")
	}
}

func TestUnsupportedOperation(t *testing.T) {
	if run(request{Op: "login", Group: "demo"})["error"] != "unsupported" {
		t.Fatal("expected key-only mode")
	}
}
