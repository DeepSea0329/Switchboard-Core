//go:build windows

// Read exactly one API-key request from the parent. This program does not
// support account operations, network requests or credential discovery.
package main

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"os"
	"unsafe"

	"golang.org/x/sys/windows"
)

type request struct {
	Op, Group, Sealed, Key string
}

type result map[string]any

var invalid = errors.New("invalid request")

func crypt(data []byte, protect bool) ([]byte, error) {
	if len(data) == 0 {
		return nil, invalid
	}
	in := windows.DataBlob{Size: uint32(len(data)), Data: &data[0]}
	var out windows.DataBlob
	var err error
	if protect {
		err = windows.CryptProtectData(&in, nil, nil, 0, nil, windows.CRYPTPROTECT_UI_FORBIDDEN, &out)
	} else {
		err = windows.CryptUnprotectData(&in, nil, nil, 0, nil, windows.CRYPTPROTECT_UI_FORBIDDEN, &out)
	}
	if err != nil {
		return nil, err
	}
	defer windows.LocalFree(windows.Handle(unsafe.Pointer(out.Data)))
	return bytes.Clone(unsafe.Slice(out.Data, out.Size)), nil
}
func seal(scope string, raw []byte) (string, error) {
	b, err := crypt(append([]byte("switchboard:v1:"+scope+"\x00"), raw...), true)
	return base64.StdEncoding.EncodeToString(b), err
}
func openSeal(scope, encoded string) ([]byte, error) {
	b, err := base64.StdEncoding.DecodeString(encoded)
	if err != nil {
		return nil, err
	}
	raw, err := crypt(b, false)
	if err != nil {
		return nil, err
	}
	v, ok := bytes.CutPrefix(raw, []byte("switchboard:v1:"+scope+"\x00"))
	if !ok {
		return nil, invalid
	}
	return v, nil
}

func run(r request) result {
	if r.Group == "" {
		return result{"error": "invalid"}
	}
	if r.Op == "protect" {
		s, e := seal("api:"+r.Group, []byte(r.Key))
		if e != nil {
			return result{"error": "seal"}
		}
		return result{"ok": true, "sealed": s}
	}
	if r.Op == "unprotect" {
		v, e := openSeal("api:"+r.Group, r.Sealed)
		if e != nil {
			return result{"error": "seal"}
		}
		return result{"ok": true, "key": string(v)}
	}
	return result{"error": "unsupported"}
}

func main() {
	var r request
	out := json.NewEncoder(os.Stdout)
	if json.NewDecoder(io.LimitReader(os.Stdin, 128<<10)).Decode(&r) != nil {
		out.Encode(result{"error": "invalid"})
		return
	}
	out.Encode(run(r))
}
