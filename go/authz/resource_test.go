package authz

import (
	"testing"
	"time"
)

// The org is in no App and an App is in itself, whatever the caller passed, as the console places them. A caller's
// AppID kept on the org would let roles assigned in that App decide an org-level action.
func TestResourceInIgnoresACallersAppForTheOrgAndApps(t *testing.T) {
	s := &snapshot{bundle: &Bundle{Org: "org-1"}}
	org := resourceIn(s, Resource{Type: "platform::Org", ID: "anything", AppID: "app-1"})
	if org.ID != "org-1" || org.AppID != "" {
		t.Fatalf("org placed at id %q, app %q", org.ID, org.AppID)
	}
	for _, given := range []string{"", "app-2"} {
		app := resourceIn(s, Resource{Type: "platform::App", ID: "app-1", AppID: given})
		if app.AppID != "app-1" {
			t.Fatalf("App given app %q placed in %q", given, app.AppID)
		}
	}
	other := resourceIn(s, Resource{Type: "demo::Project", ID: "p1", AppID: "app-1"})
	if other.AppID != "app-1" {
		t.Fatalf("a module's resource lost its App: %q", other.AppID)
	}
}

// A check that leaves out an attribute its type requires is refused: a Deny rule that tests the attribute wouldn't
// apply to it otherwise.
func TestInputProblemNeedsATypesRequiredAttributes(t *testing.T) {
	s := &snapshot{bundle: &Bundle{Org: "org-1", RequiredAttributes: map[string][]string{"demo::Project": {"environment"}}}}
	if got := s.inputProblem("demo:project:read", Resource{Type: "demo::Project", ID: "p1", AppID: "app-1"}); got != "attribute-required" {
		t.Fatalf("a check without the attribute: %q", got)
	}
	stated := Resource{Type: "demo::Project", ID: "p1", AppID: "app-1", Attributes: map[string]string{"environment": "sandbox"}}
	if got := s.inputProblem("demo:project:read", stated); got != "" {
		t.Fatalf("a check with the attribute: %q", got)
	}
	if got := s.inputProblem("demo:task:read", Resource{Type: "demo::Task", ID: "t1", AppID: "app-1"}); got != "" {
		t.Fatalf("a type that requires none: %q", got)
	}
}

// An extension's action needs its licensed feature only to change what the feature set up, as in the console.
func TestAnExtensionsActionNeedsItsLicensedFeature(t *testing.T) {
	now := time.Now()
	action := func(use string) *Bundle {
		return &Bundle{Org: "org-1", ExtensionActions: map[string]BundleExtensionAction{"sso:connection:update": {Feature: "sso", Use: use}}}
	}
	in := loadInput{Action: "sso:connection:update", Now: now}
	cases := []struct {
		name string
		s    *snapshot
		want string
	}{
		{"no license", &snapshot{bundle: action("change"), paidModules: map[string]bool{"sso": true}}, "module-not-entitled"},
		{"licensed", &snapshot{bundle: action("change"), paidModules: map[string]bool{"sso": true}, entitlements: map[string]time.Time{"sso": {}}}, ""},
		{"read-only", &snapshot{bundle: action("change"), paidModules: map[string]bool{"sso": true}, entitlements: map[string]time.Time{"sso": {}},
			licensing: map[string]licensingTerms{"sso": {readOnlyAt: now.Add(-time.Hour)}}}, "module-read-only"},
		{"locked", &snapshot{bundle: action("change"), paidModules: map[string]bool{"sso": true}, entitlements: map[string]time.Time{"sso": {}},
			licensing: map[string]licensingTerms{"sso": {lockedAt: now.Add(-time.Hour)}}}, "module-not-entitled"},
		{"reading", &snapshot{bundle: action("read"), paidModules: map[string]bool{"sso": true}}, ""},
		{"removing", &snapshot{bundle: action("remove"), paidModules: map[string]bool{"sso": true}}, ""},
		{"a bundle with no entitlement gate", &snapshot{bundle: action("change")}, ""},
	}
	for _, c := range cases {
		if got := c.s.moduleProblem(in); got != c.want {
			t.Errorf("%s: %q, want %q", c.name, got, c.want)
		}
	}
}
