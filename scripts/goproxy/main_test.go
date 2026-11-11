package main

import "testing"

func TestVersionOf(t *testing.T) {
	cases := map[string]bool{"go/v1.2.3": true, "go/v0.1.0": true, "v1.2.3": false, "go/1.2.3": false, "go/v1": false}
	for tag, ok := range cases {
		_, err := versionOf(tag)
		if (err == nil) != ok {
			t.Errorf("versionOf(%q) error = %v, want ok=%v", tag, err, ok)
		}
	}
}
