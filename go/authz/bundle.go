package authz

import (
	"fmt"
	"time"

	"github.com/cedar-policy/cedar-go"
)

// Bundle is an org's authorization data, as GET /api/core-platform/v1/authz/bundles/{orgId} returns it
// (specs/004-authorization/contracts/http.md, "Bundles").
type Bundle struct {
	Format         int                 `json:"format"`
	Org            string              `json:"org"`
	Version        string              `json:"version"`
	Policies       map[string]string   `json:"policies"`
	System         []string            `json:"system"`
	Guardrails     []BundleGuardrail   `json:"guardrails"`
	PermissionSets map[string][]string `json:"permissionSets"`
	Roles          map[string][]string `json:"roles"`
	Assignments    []BundleAssignment  `json:"assignments"`
	Teams          map[string][]string `json:"teams"`
	Apps           []string            `json:"apps"`
	// AppModules lists each live App's enabled modules (feature 005). A module's actions are denied in other Apps.
	AppModules map[string][]string `json:"appModules"`
	// PaidModules lists modules that need an entitlement (feature 007). Absent in older bundles: no entitlement gate.
	PaidModules []string `json:"paidModules,omitempty"`
	// Entitlements maps a module id to its expiry (RFC 3339), or null for none.
	Entitlements map[string]*string `json:"entitlements,omitempty"`
	Disabled     BundleDisabled     `json:"disabled"`
	Actions      []BundleAction     `json:"actions"`
	Labels       BundleLabels       `json:"labels"`
}

// BundleGuardrail is one guardrail policy and the Apps it covers: ["all"] or App ids, decoded from "all" or a list.
type BundleGuardrail struct {
	Policy string   `json:"policy"`
	Set    string   `json:"set"`
	Apps   AppScope `json:"apps"`
}

// AppScope is "all" or a list of App ids.
type AppScope struct {
	All  bool
	Apps []string
}

func (s *AppScope) UnmarshalJSON(data []byte) error {
	if string(data) == `"all"` {
		s.All = true
		return nil
	}
	return jsonUnmarshal(data, &s.Apps)
}

func (s AppScope) covers(app string) bool {
	if s.All {
		return true
	}
	for _, candidate := range s.Apps {
		if app != "" && candidate == app {
			return true
		}
	}
	return false
}

// BundleAssignment is one role assignment: to a user, team or service account, for the whole org (App "") or one App.
type BundleAssignment struct {
	ID             string  `json:"id"`
	Role           string  `json:"role"`
	User           string  `json:"user,omitempty"`
	Team           string  `json:"team,omitempty"`
	ServiceAccount string  `json:"serviceAccount,omitempty"`
	App            *string `json:"app"`
}

type BundleDisabled struct {
	Users           []string `json:"users"`
	Apps            []string `json:"apps"`
	Teams           []string `json:"teams"`
	ServiceAccounts []string `json:"serviceAccounts"`
}

type BundleAction struct {
	ID      string   `json:"id"`
	Parents []string `json:"parents"`
}

type PolicyLabel struct {
	Kind            string `json:"kind"`
	PermissionSetID string `json:"permissionSetId,omitempty"`
	PermissionSet   string `json:"permissionSet,omitempty"`
	Rule            string `json:"rule,omitempty"`
}

type BundleLabels struct {
	Policies       map[string]PolicyLabel `json:"policies"`
	Roles          map[string]string      `json:"roles"`
	PermissionSets map[string]string      `json:"permissionSets"`
	Teams          map[string]string      `json:"teams"`
	Apps           map[string]string      `json:"apps"`
}

// snapshot is a bundle with its policies parsed and lookups built, once per bundle version.
type snapshot struct {
	bundle      *Bundle
	policies    map[string]*cedar.Policy
	teamsByUser map[string][]string
	disabled    map[string]map[string]bool
	apps        map[string]bool
	appModules  map[string]map[string]bool
	paidModules map[string]bool
	// entitlements maps a module to its expiry; the zero time means no expiry.
	entitlements  map[string]time.Time
	actionParents map[string][]string
}

func set(values []string) map[string]bool {
	out := make(map[string]bool, len(values))
	for _, value := range values {
		out[value] = true
	}
	return out
}

func newSnapshot(bundle *Bundle) (*snapshot, error) {
	if bundle.Format != 1 {
		return nil, fmt.Errorf("authz: unsupported bundle format %d", bundle.Format)
	}
	s := &snapshot{
		bundle:      bundle,
		policies:    make(map[string]*cedar.Policy, len(bundle.Policies)),
		teamsByUser: map[string][]string{},
		disabled: map[string]map[string]bool{
			"users":           set(bundle.Disabled.Users),
			"apps":            set(bundle.Disabled.Apps),
			"teams":           set(bundle.Disabled.Teams),
			"serviceAccounts": set(bundle.Disabled.ServiceAccounts),
		},
		apps:          set(bundle.Apps),
		appModules:    make(map[string]map[string]bool, len(bundle.AppModules)),
		actionParents: map[string][]string{},
	}
	for app, modules := range bundle.AppModules {
		s.appModules[app] = set(modules)
	}
	if bundle.PaidModules != nil {
		s.paidModules = set(bundle.PaidModules)
	}
	s.entitlements = make(map[string]time.Time, len(bundle.Entitlements))
	for module, expires := range bundle.Entitlements {
		if expires == nil {
			s.entitlements[module] = time.Time{}
			continue
		}
		at, err := time.Parse(time.RFC3339, *expires)
		if err != nil {
			return nil, fmt.Errorf("authz: entitlement for %s has an invalid expiry: %w", module, err)
		}
		s.entitlements[module] = at
	}
	for id, text := range bundle.Policies {
		var policy cedar.Policy
		if err := policy.UnmarshalCedar([]byte(text)); err != nil {
			return nil, fmt.Errorf("authz: policy %s doesn't parse: %w", id, err)
		}
		s.policies[id] = &policy
	}
	for team, members := range bundle.Teams {
		for _, user := range members {
			s.teamsByUser[user] = append(s.teamsByUser[user], team)
		}
	}
	for _, action := range bundle.Actions {
		s.actionParents[action.ID] = action.Parents
	}
	return s, nil
}
