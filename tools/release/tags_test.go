package main

import (
	"slices"
	"testing"
)

// Выпускной компаньон собирается с тегом release (в нём не действуют WAYSPLIT_SINGBOX и
// WAYSPLIT_XRAY) и по-прежнему повторяемо: без путей этого компьютера и сведений git.
func TestCompanionBuildArgs(t *testing.T) {
	args := companionBuildArgs(`C:\tmp\waysplit-host.exe`)
	for _, want := range []string{"build", "-tags=release", "-trimpath", "-buildvcs=false", "-ldflags=-s -w"} {
		if !slices.Contains(args, want) {
			t.Errorf("нет %q в %q", want, args)
		}
	}
	if i := slices.Index(args, "-o"); i < 0 || args[i+1] != `C:\tmp\waysplit-host.exe` || args[len(args)-1] != "." {
		t.Errorf("аргументы %q", args)
	}
}
