package authz

import (
	"fmt"
	"strings"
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
	// Entitlements maps a module id to when its actions stop (RFC 3339), or null for none. Since feature 009 that's
	// the read-only start, so a consumer that only reads this field fails closed.
	Entitlements map[string]*string `json:"entitlements,omitempty"`
	// Licensing holds each entitled module's terms (feature 009). Absent from older producers: 007's rule applies.
	Licensing map[string]BundleLicensing `json:"licensing,omitempty"`
	// LicenseKeys are the license keys covering the org, for a paid module's own licensing.Verify (feature 009).
	LicenseKeys []string `json:"licenseKeys,omitempty"`
	// LicensingRefreshAt is when a license source locks, which can change the seats and Apps above; fetch the
	// bundle again after it (feature 009). Absent when no change is due.
	LicensingRefreshAt *string        `json:"licensingRefreshAt,omitempty"`
	Disabled           BundleDisabled `json:"disabled"`
	Actions            []BundleAction `json:"actions"`
	// ResourceTypes is each module resource type's scope, "app" or "org-or-app", by Cedar type. Absent from older
	// consoles, which then don't have these checks made.
	ResourceTypes map[string]string `json:"resourceTypes,omitempty"`
	// ExtensionActions are an extension's actions that need a licensed feature, by action id. Use is "read", "remove"
	// or "change"; only "change" needs the license. Absent when no extension declares one.
	ExtensionActions map[string]BundleExtensionAction `json:"extensionActions,omitempty"`
	// RequiredAttributes is the attributes every check on a resource type must pass, by Cedar type. A check that
	// leaves one out is denied: a Deny rule that tests it wouldn't apply otherwise. Absent when no module declares one.
	RequiredAttributes map[string][]string `json:"requiredAttributes,omitempty"`
	// Events are the module events a backend may record (feature 011). Absent from older consoles: every event is
	// then undeclared and refused.
	Events []BundleEvent `json:"events,omitempty"`
	Labels BundleLabels  `json:"labels"`
}

// BundleEvent is one declared module event and its resource types, as Cedar types; none for an event about no
// resource.
type BundleEvent struct {
	ID            string   `json:"id"`
	ResourceTypes []string `json:"resourceTypes"`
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
	// Level is the action's declared level: read, write, admin or owner (feature 009). Empty counts as not reading.
	Level string `json:"level,omitempty"`
	// AppliesTo is an action's resource types, as Cedar types. Groups have none, and older consoles send none.
	AppliesTo []string `json:"appliesTo,omitempty"`
}

// BundleExtensionAction is the licensed feature an extension's action belongs to, and what the action does with it.
type BundleExtensionAction struct {
	Feature string `json:"feature"`
	Use     string `json:"use"`
}

// BundleLicensing is a paid module's licensing terms (specs/009-licensing-paid-modules/contracts/authz-bundle.md).
type BundleLicensing struct {
	EndsAt     *string `json:"endsAt,omitempty"`
	ReadOnlyAt *string `json:"readOnlyAt"`
	LockedAt   *string `json:"lockedAt"`
	// Seats are the users with an effective seat. Nil when the module has no seat limit; empty means nobody.
	Seats         *[]string `json:"seats,omitempty"`
	OverLimitApps []string  `json:"overLimitApps,omitempty"`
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
	entitlements map[string]time.Time
	licensing    map[string]licensingTerms
	// licensingRefreshAt is the bundle's LicensingRefreshAt; zero when none.
	licensingRefreshAt time.Time
	actionParents      map[string][]string
	actionLevels       map[string]string
	// actionTypes is each declared action's resource types; empty for a bundle from before they were sent.
	actionTypes map[string]map[string]bool
	// events is each declared module event (feature 011), by action id.
	events map[string]declaredEvent
}

// declaredEvent is a module event: its module, the action's prefix before the first ":", and its resource types.
type declaredEvent struct {
	module        string
	resourceTypes map[string]bool
}

// licensingTerms is a module's indexed licensing; zero times mean no end, and nil seats mean no seat limit.
type licensingTerms struct {
	readOnlyAt, lockedAt time.Time
	seats                map[string]bool
	overLimitApps        map[string]bool
}

func parseTime(value *string, what string) (time.Time, error) {
	if value == nil {
		return time.Time{}, nil
	}
	at, err := time.Parse(time.RFC3339, *value)
	if err != nil {
		return time.Time{}, fmt.Errorf("authz: %s isn't a valid time: %w", what, err)
	}
	return at, nil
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
		actionLevels:  map[string]string{},
		actionTypes:   map[string]map[string]bool{},
		licensing:     make(map[string]licensingTerms, len(bundle.Licensing)),
		events:        make(map[string]declaredEvent, len(bundle.Events)),
	}
	for _, event := range bundle.Events {
		module, _, _ := strings.Cut(event.ID, ":")
		s.events[event.ID] = declaredEvent{module: module, resourceTypes: set(event.ResourceTypes)}
	}
	refreshAt, err := parseTime(bundle.LicensingRefreshAt, "licensingRefreshAt")
	if err != nil {
		return nil, err
	}
	s.licensingRefreshAt = refreshAt
	for module, terms := range bundle.Licensing {
		readOnlyAt, err := parseTime(terms.ReadOnlyAt, module+" readOnlyAt")
		if err != nil {
			return nil, err
		}
		lockedAt, err := parseTime(terms.LockedAt, module+" lockedAt")
		if err != nil {
			return nil, err
		}
		indexed := licensingTerms{readOnlyAt: readOnlyAt, lockedAt: lockedAt, overLimitApps: set(terms.OverLimitApps)}
		if terms.Seats != nil {
			indexed.seats = set(*terms.Seats)
		}
		s.licensing[module] = indexed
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
		if action.Level != "" {
			s.actionLevels[action.ID] = action.Level
		}
		if len(action.AppliesTo) > 0 {
			s.actionTypes[action.ID] = set(action.AppliesTo)
		}
	}
	return s, nil
}

// inputProblem is what the console refuses before deciding (src/server/authz/access.ts), or "": an action no module
// declares, a resource type none declares, an App-scoped resource without its App, or an action on a type it doesn't
// apply to, or a check that leaves out an attribute its type requires. Each is denied as not found. A bundle from an older console has no declarations to check against.
func (s *snapshot) inputProblem(action string, r Resource) string {
	if len(s.actionTypes) > 0 {
		types, declared := s.actionTypes[action]
		if !declared {
			return "unknown-action"
		}
		if !types[r.Type] {
			return "action-not-for-type"
		}
	}
	if len(s.bundle.ResourceTypes) > 0 && r.Type != "platform::Org" && r.Type != "platform::App" {
		scope, declared := s.bundle.ResourceTypes[r.Type]
		if !declared {
			return "unknown-resource-type"
		}
		if scope == "app" && r.AppID == "" {
			return "app-required"
		}
	}
	// A resource with id "*" is the console's page probe, asked without attributes; the rule doesn't apply to it.
	for _, name := range s.bundle.RequiredAttributes[r.Type] {
		if _, passed := r.Attributes[name]; !passed && r.ID != "*" {
			return "attribute-required"
		}
	}
	return ""
}
