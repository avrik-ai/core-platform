package authz

import (
	"encoding/json"
	"os"
	"testing"
)

// The shared fixtures (FR-039, SC-002): every case gets the decision and determining policies the console got.
func TestFixtureParity(t *testing.T) {
	raw, err := os.ReadFile("testdata/fixtures.json")
	if err != nil {
		t.Fatal(err)
	}
	var fixtures struct {
		Scenarios []struct {
			Name     string `json:"name"`
			Bundle   Bundle `json:"bundle"`
			Requests []struct {
				Name          string `json:"name"`
				Principal     struct{ Type, ID string }
				CredentialApp string `json:"credentialApp"`
				RequestApp    string `json:"requestApp"`
				Action        string `json:"action"`
				Resource      struct {
					Type       string            `json:"type"`
					ID         string            `json:"id"`
					App        string            `json:"app"`
					Attributes map[string]string `json:"attributes"`
					Tags       map[string]string `json:"tags"`
					CreatedBy  string            `json:"createdBy"`
				} `json:"resource"`
				Decision string   `json:"decision"`
				Policies []string `json:"policies"`
				Reason   string   `json:"reason"`
			} `json:"requests"`
		} `json:"scenarios"`
	}
	if err := json.Unmarshal(raw, &fixtures); err != nil {
		t.Fatal(err)
	}
	cases := 0
	for _, scenario := range fixtures.Scenarios {
		s, err := newSnapshot(&scenario.Bundle)
		if err != nil {
			t.Fatalf("%s: %v", scenario.Name, err)
		}
		for _, request := range scenario.Requests {
			got := s.decide(loadInput{
				Principal:     principal{Type: request.Principal.Type, ID: request.Principal.ID},
				CredentialApp: request.CredentialApp,
				RequestApp:    request.RequestApp,
				Action:        request.Action,
				Resource: located{
					CedarType:  request.Resource.Type,
					ID:         request.Resource.ID,
					AppID:      request.Resource.App,
					Attributes: request.Resource.Attributes,
					Tags:       request.Resource.Tags,
					CreatedBy:  request.Resource.CreatedBy,
				},
			})
			if got.Decision != request.Decision {
				t.Errorf("%s / %s: decision %s, the console decided %s", scenario.Name, request.Name, got.Decision, request.Decision)
			}
			if got.Reason != request.Reason {
				t.Errorf("%s / %s: reason %q, the console had %q", scenario.Name, request.Name, got.Reason, request.Reason)
			}
			want := request.Policies
			if want == nil {
				want = []string{}
			}
			if got.Policies == nil {
				got.Policies = []string{}
			}
			if len(got.Policies) != len(want) {
				t.Errorf("%s / %s: policies %v, the console had %v", scenario.Name, request.Name, got.Policies, want)
				continue
			}
			for i := range want {
				if got.Policies[i] != want[i] {
					t.Errorf("%s / %s: policies %v, the console had %v", scenario.Name, request.Name, got.Policies, want)
					break
				}
			}
			cases++
		}
	}
	if cases < 25 {
		t.Fatalf("only %d cases ran", cases)
	}
}
