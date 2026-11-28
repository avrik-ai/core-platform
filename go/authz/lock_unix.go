//go:build unix

package authz

import (
	"os"
	"syscall"
)

// openNoFollow refuses a symbolic link where a leftover spool file is expected.
const openNoFollow = syscall.O_NOFOLLOW

// lockFile takes an exclusive lock on a spool file. With wait false it fails at once when another process holds it.
func lockFile(file *os.File, wait bool) error {
	how := syscall.LOCK_EX
	if !wait {
		how |= syscall.LOCK_NB
	}
	return syscall.Flock(int(file.Fd()), how)
}

func unlockFile(file *os.File) error {
	return syscall.Flock(int(file.Fd()), syscall.LOCK_UN)
}

// ownSpoolFile reports whether an open file is one this user's process could have left: a regular file, owned by
// this user, that nobody else can write. In a shared folder such as the system's temporary one, anything else may have
// been put there by another local user to be delivered as this backend's records.
func ownSpoolFile(file *os.File) bool {
	info, err := file.Stat()
	if err != nil || !info.Mode().IsRegular() || info.Mode().Perm()&0o022 != 0 {
		return false
	}
	stat, ok := info.Sys().(*syscall.Stat_t)
	return ok && int(stat.Uid) == os.Geteuid()
}

// temporaryFilesystem reports a tmpfs spool directory, whose records disappear with the machine (Linux only).
func temporaryFilesystem(dir string) bool {
	var stat syscall.Statfs_t
	if syscall.Statfs(dir, &stat) != nil {
		return false
	}
	return int64(stat.Type) == 0x01021994
}
