//go:build windows

// The portable launcher only starts scripts adjacent to this executable.
package main

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"unsafe"
)

func alert(message string) {
	caption, _ := syscall.UTF16PtrFromString("Switchboard Core")
	body, _ := syscall.UTF16PtrFromString(message)
	user32 := syscall.NewLazyDLL(filepath.Join(os.Getenv("SystemRoot"), "System32", "user32.dll"))
	user32.NewProc("MessageBoxW").Call(0, uintptr(unsafe.Pointer(body)), uintptr(unsafe.Pointer(caption)), 0x10)
}

func launch() error {
	exe, err := os.Executable()
	if err != nil {
		return err
	}
	root := filepath.Dir(exe)
	script := "start.ps1"
	var extra []string
	switch strings.Join(os.Args[1:], " ") {
	case "":
	case "--no-browser":
		extra = []string{"-NoBrowser"}
	case "--stop":
		script = "stop.ps1"
	default:
		return fmt.Errorf("可选参数为 --no-browser 或 --stop")
	}
	shell := filepath.Join(os.Getenv("SystemRoot"), "System32", "WindowsPowerShell", "v1.0", "powershell.exe")
	entry := filepath.Join(root, "Source", script)
	for _, file := range []string{shell, entry, filepath.Join(root, "runtime", "node.exe"), filepath.Join(root, "Source", "apps", "gateway", "src", "main.mjs")} {
		if st, e := os.Stat(file); e != nil || !st.Mode().IsRegular() {
			return fmt.Errorf("缺少 %s，请完整解压后再启动。", filepath.Base(file))
		}
	}
	data := filepath.Join(root, "Data")
	if err = os.MkdirAll(data, 0700); err != nil {
		return fmt.Errorf("目录不可写，请把整个文件夹移到可写的位置。")
	}
	// Keep user profile overrides, test endpoints and Node startup flags
	// from another installation out of this copy.
	for _, item := range os.Environ() {
		key, _, _ := strings.Cut(item, "=")
		name := strings.ToUpper(key)
		if strings.HasPrefix(name, "SWITCHBOARD_") || name == "NODE_OPTIONS" || name == "NODE_PATH" || name == "ROUTER_STATE" {
			os.Unsetenv(key)
		}
	}
	os.Setenv("SWITCHBOARD_DATA", data)
	args := []string{"-NoLogo", "-NoProfile", "-NonInteractive", "-STA", "-WindowStyle", "Hidden", "-ExecutionPolicy", "Bypass", "-File", entry}
	cmd := exec.Command(shell, append(args, extra...)...)
	cmd.Dir = root
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true}
	log, err := os.OpenFile(filepath.Join(data, "launcher.log"), os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0600)
	if err != nil {
		return fmt.Errorf("无法写入 Data 目录，请在可写目录运行。")
	}
	defer log.Close()
	cmd.Stdout, cmd.Stderr = log, log
	if err = cmd.Run(); err != nil {
		return fmt.Errorf("操作未完成，请查看 Data 文件夹内的 launcher.log 和 gateway.err.log。")
	}
	return nil
}

func main() {
	if err := launch(); err != nil {
		if len(os.Args) == 1 {
			alert(err.Error())
		}
		os.Exit(1)
	}
}
