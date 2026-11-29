package authz

import (
	"encoding/json"
	"sort"
	"strings"
	"time"

	"github.com/cedar-policy/cedar-go"
	"github.com/cedar-policy/cedar-go/types"
)

var jsonUnmarshal = json.Unmarshal

// The loader (specs/004-authorization/data-model.md, "Entity model"). It must follow the TypeScript loader in
// src/server/authz/loader.ts step by step; the shared fixtures prove they agree.

type principal struct {
	Type string // "user" or "service_account"
	ID   string
}

type located struct {
	CedarType  string
	ID         string
	AppID      string // "" for org-level resources
	Attributes map[string]string
	Tags       map[string]string
	CreatedBy  string
}

type loadInput struct {
	Principal     principal
	CredentialApp string
	RequestApp    string
	Action        string
	Resource      located
	// Now is the decision's clock (feature 009); zero means time.Now().
	Now time.Time
}

type holding struct {
	Role string
	Team string // "" when held directly
	App  string
}

// locationProblem is loader step 1: anything outside the org, a removed App, or another App than the request's or
// the credential's, is not found.
func (s *snapshot) locationProblem(in loadInput) string {
	app := in.Resource.AppID
	if app != "" && (!s.apps[app] || s.disabled["apps"][app]) {
		return "app-not-in-org"
	}
	if in.RequestApp != "" && app != "" && app != in.RequestApp {
		return "other-app"
	}
	if in.CredentialApp != "" && app != in.CredentialApp {
		return "outside-credential-app"
	}
	return ""
}

// moduleProblem is the module gates (src/server/authz/loader.ts). Entitlement (features 007 and 009,
// specs/009-licensing-paid-modules/contracts/authz-bundle.md): a paid module's action is not found when the org has no
// license or it's locked; from the read-only stage only reading actions are allowed; a user needs a seat when the
// module has a seat limit; and an App over a lowered App limit is refused. Enablement (feature 005): a module's action
// on a resource in an App where the module isn't on is not found. Platform actions aren't gated.
func (s *snapshot) moduleProblem(in loadInput) string {
	now := in.Now
	if now.IsZero() {
		now = time.Now()
	}
	// An extension's action is gated by its licensed feature, as the console gates it: without the license, what the
	// feature set up stays readable and removable, and only changing it is refused.
	if extension, declared := s.bundle.ExtensionActions[in.Action]; declared {
		return s.featureProblem(extension, now)
	}
	module, _, found := strings.Cut(in.Action, ":")
	if !found || module == "platform" || module == "" {
		return ""
	}
	if s.paidModules[module] {
		expires, entitled := s.entitlements[module]
		if !entitled {
			return "module-not-entitled"
		}
		terms, licensed := s.licensing[module]
		if licensed {
			if !terms.lockedAt.IsZero() && !now.Before(terms.lockedAt) {
				return "module-not-entitled"
			}
			if !terms.readOnlyAt.IsZero() && !now.Before(terms.readOnlyAt) && s.actionLevels[in.Action] != "read" {
				return "module-read-only"
			}
			if terms.seats != nil && in.Principal.Type == "user" && !terms.seats[in.Principal.ID] {
				return "module-no-seat"
			}
			if in.Resource.AppID != "" && terms.overLimitApps[in.Resource.AppID] {
				return "module-over-limit"
			}
		} else if !expires.IsZero() && !expires.After(now) {
			// A bundle from before feature 009: 007's rule.
			return "module-not-entitled"
		}
	}
	app := in.Resource.AppID
	if app == "" {
		return ""
	}
	if s.appModules[app][module] {
		return ""
	}
	return "module-off"
}

// featureProblem is the license refusal for an extension's action, or "". Reading and removing always work.
func (s *snapshot) featureProblem(extension BundleExtensionAction, now time.Time) string {
	if extension.Use != "change" || s.paidModules == nil {
		return ""
	}
	if _, entitled := s.entitlements[extension.Feature]; !entitled {
		return "module-not-entitled"
	}
	if terms, licensed := s.licensing[extension.Feature]; licensed {
		if !terms.lockedAt.IsZero() && !now.Before(terms.lockedAt) {
			return "module-not-entitled"
		}
		if !terms.readOnlyAt.IsZero() && !now.Before(terms.readOnlyAt) {
			return "module-read-only"
		}
	}
	return ""
}

// holdings are loader steps 2 to 4: the roles that apply to the principal where the resource is.
func (s *snapshot) holdings(p principal, app string) ([]holding, []string) {
	if p.Type == "user" && s.disabled["users"][p.ID] {
		return nil, nil
	}
	if p.Type == "service_account" && s.disabled["serviceAccounts"][p.ID] {
		return nil, nil
	}
	var teams []string
	if p.Type == "user" {
		for _, team := range s.teamsByUser[p.ID] {
			if !s.disabled["teams"][team] {
				teams = append(teams, team)
			}
		}
	}
	isTeam := set(teams)
	var out []holding
	for _, a := range s.bundle.Assignments {
		if _, ok := s.bundle.Roles[a.Role]; !ok {
			continue
		}
		assignedApp := ""
		if a.App != nil {
			assignedApp = *a.App
			if assignedApp != app || s.disabled["apps"][assignedApp] {
				continue
			}
		}
		switch {
		case p.Type == "user" && a.User == p.ID:
			out = append(out, holding{Role: a.Role, App: assignedApp})
		case p.Type == "service_account" && a.ServiceAccount == p.ID:
			out = append(out, holding{Role: a.Role, App: assignedApp})
		case a.Team != "" && isTeam[a.Team]:
			out = append(out, holding{Role: a.Role, Team: a.Team, App: assignedApp})
		}
	}
	return out, teams
}

func uid(kind, id string) types.EntityUID {
	return types.NewEntityUID(types.EntityType(kind), types.String(id))
}

type loaded struct {
	request  cedar.Request
	entities types.EntityMap
	policies *cedar.PolicySet
	holdings []holding
}

// load is loader steps 5 to 8: entities, context and the policy slice.
func (s *snapshot) load(in loadInput, includeGuardrails bool) loaded {
	holdings, teams := s.holdings(in.Principal, in.Resource.AppID)
	direct := map[string]bool{}
	teamRoles := map[string]map[string]bool{}
	roles := map[string]bool{}
	for _, h := range holdings {
		roles[h.Role] = true
		if h.Team == "" {
			direct[h.Role] = true
		} else {
			if teamRoles[h.Team] == nil {
				teamRoles[h.Team] = map[string]bool{}
			}
			teamRoles[h.Team][h.Role] = true
		}
	}
	entities := types.EntityMap{}
	add := func(e types.Entity) { entities[e.UID] = e }
	principalType := "platform::User"
	if in.Principal.Type == "service_account" {
		principalType = "platform::ServiceAccount"
	}
	var parents []types.EntityUID
	for _, team := range teams {
		parents = append(parents, uid("platform::Team", team))
	}
	for role := range direct {
		parents = append(parents, uid("platform::Role", role))
	}
	add(types.Entity{UID: uid(principalType, in.Principal.ID), Parents: types.NewEntityUIDSet(parents...)})
	for _, team := range teams {
		var teamParents []types.EntityUID
		for role := range teamRoles[team] {
			teamParents = append(teamParents, uid("platform::Role", role))
		}
		add(types.Entity{UID: uid("platform::Team", team), Parents: types.NewEntityUIDSet(teamParents...)})
	}
	sets := map[string]bool{}
	for role := range roles {
		var roleParents []types.EntityUID
		for _, permissionSet := range s.bundle.Roles[role] {
			sets[permissionSet] = true
			roleParents = append(roleParents, uid("platform::PermissionSet", permissionSet))
		}
		add(types.Entity{UID: uid("platform::Role", role), Parents: types.NewEntityUIDSet(roleParents...)})
	}
	for permissionSet := range sets {
		add(types.Entity{UID: uid("platform::PermissionSet", permissionSet)})
	}
	org := uid("platform::Org", s.bundle.Org)
	add(types.Entity{UID: org})
	r := in.Resource
	if r.AppID != "" {
		add(types.Entity{UID: uid("platform::App", r.AppID), Parents: types.NewEntityUIDSet(org)})
	}
	resourceUID := uid(r.CedarType, r.ID)
	switch r.CedarType {
	case "platform::Org":
		resourceUID = org
	case "platform::App":
		resourceUID = uid("platform::App", r.ID)
	default:
		attrs := types.RecordMap{}
		for name, value := range r.Attributes {
			attrs[types.String(name)] = types.String(value)
		}
		if r.CreatedBy != "" {
			attrs["createdBy"] = uid("platform::User", r.CreatedBy)
		}
		tags := types.RecordMap{}
		for key, value := range r.Tags {
			tags[types.String(key)] = types.String(value)
		}
		parent := org
		if r.AppID != "" {
			parent = uid("platform::App", r.AppID)
		}
		add(types.Entity{UID: resourceUID, Parents: types.NewEntityUIDSet(parent), Attributes: types.NewRecord(attrs), Tags: types.NewRecord(tags)})
	}
	if in.CredentialApp != "" && in.CredentialApp != r.AppID {
		add(types.Entity{UID: uid("platform::App", in.CredentialApp), Parents: types.NewEntityUIDSet(org)})
	}
	queue := []string{in.Action}
	seen := map[string]bool{}
	for len(queue) > 0 {
		id := queue[0]
		queue = queue[1:]
		if seen[id] {
			continue
		}
		seen[id] = true
		var actionParents []types.EntityUID
		for _, parent := range s.actionParents[id] {
			actionParents = append(actionParents, uid("platform::Action", parent))
			queue = append(queue, parent)
		}
		add(types.Entity{UID: uid("platform::Action", id), Parents: types.NewEntityUIDSet(actionParents...)})
	}
	context := types.RecordMap{"org": org}
	if in.CredentialApp != "" {
		context["credentialApp"] = uid("platform::App", in.CredentialApp)
	}

	slice := cedar.NewPolicySet()
	addPolicy := func(id string) {
		if policy, ok := s.policies[id]; ok {
			slice.Add(cedar.PolicyID(id), policy)
		}
	}
	for _, id := range s.bundle.System {
		addPolicy(id)
	}
	if includeGuardrails {
		for _, guardrail := range s.bundle.Guardrails {
			if guardrail.Apps.covers(r.AppID) {
				addPolicy(guardrail.Policy)
			}
		}
	}
	for permissionSet := range sets {
		for _, id := range s.bundle.PermissionSets[permissionSet] {
			addPolicy(id)
		}
	}
	return loaded{
		request: cedar.Request{
			Principal: uid(principalType, in.Principal.ID),
			Action:    uid("platform::Action", in.Action),
			Resource:  resourceUID,
			Context:   types.NewRecord(context),
		},
		entities: entities,
		policies: slice,
		holdings: holdings,
	}
}

// outcome is one decision: "allow", "deny" or "not-found", with the sorted determining policy ids.
type outcome struct {
	Decision string
	Policies []string
	Errors   []string
	// Reason is the gate's reason for a not-found decision, such as module-read-only.
	Reason   string
	holdings []holding
}

// errorText is what a decision record's Error holds: the evaluation errors, or the gate's reason.
func (o outcome) errorText() string {
	if len(o.Errors) > 0 {
		return strings.Join(o.Errors, "; ")
	}
	return o.Reason
}

// decide runs the loader and Cedar for one request. A policy that errors fails closed, as in the console.
func (s *snapshot) decide(in loadInput) outcome {
	problem := s.locationProblem(in)
	if problem == "" {
		problem = s.moduleProblem(in)
	}
	if problem != "" {
		// The reason goes into the decision record's Error, as the console records it (feature 009).
		return outcome{Decision: "not-found", Reason: problem}
	}
	l := s.load(in, true)
	decision, diagnostic := cedar.Authorize(l.policies, l.entities, l.request)
	policies := make([]string, 0, len(diagnostic.Reasons))
	for _, reason := range diagnostic.Reasons {
		policies = append(policies, string(reason.PolicyID))
	}
	sort.Strings(policies)
	var errors []string
	for _, e := range diagnostic.Errors {
		errors = append(errors, string(e.PolicyID)+": "+e.Message)
	}
	result := "deny"
	if decision == cedar.Allow && len(errors) == 0 {
		result = "allow"
	}
	return outcome{Decision: result, Policies: policies, Errors: errors, holdings: l.holdings}
}
