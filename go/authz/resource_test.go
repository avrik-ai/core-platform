package authz

import "testing"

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
