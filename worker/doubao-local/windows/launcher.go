package main

import (
 "os"
 "os/exec"
 "path/filepath"
 "syscall"
)
func main() {
 exe, err := os.Executable()
 if err != nil { panic(err) }
 root := filepath.Dir(exe)
 shell := filepath.Join(os.Getenv("SystemRoot"),"System32","WindowsPowerShell","v1.0","powershell.exe")
 cmd := exec.Command(shell,"-NoProfile","-STA","-ExecutionPolicy","Bypass","-File",filepath.Join(root,"panel.ps1"))
 cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow:true}
 if err := cmd.Run(); err != nil {os.Exit(1)}
}
