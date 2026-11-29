package licensing

import (
	"encoding/json"
	"os"
	"testing"
	"time"

	"github.com/lestrrat-go/jwx/v3/jwk"
)

// The shared fixtures (research R14): every case must give the result the TypeScript verifyLicense gave when the file
// was generated (FR-041, SC-002).
type fixtureFile struct {
	PublicJwks json.RawMessage `json:"publicJwks"`
	Cases      []struct {
		Name    string `json:"name"`
		Token   string `json:"token"`
		Options struct {
			Module         string `json:"module"`
			OrgID          string `json:"orgId"`
			InstallationID string `json:"installationId"`
			Now            string `json:"now"`
		} `json:"options"`
		Expected map[string]any `json:"expected"`
	} `json:"cases"`
}

func asJSON(c Check) map[string]any {
	if !c.Licensed {
		return map[string]any{"licensed": false, "reason": c.Reason}
	}
	limits := map[string]any{}
	if c.Seats != nil {
		limits["seats"] = float64(*c.Seats)
	}
	if c.Apps != nil {
		limits["apps"] = float64(*c.Apps)
	}
	return map[string]any{
		"licensed":    true,
		"stage":       c.Stage,
		"endsAt":      c.EndsAt.UTC().Format("2006-01-02T15:04:05.000Z"),
		"nextStageAt": c.NextStageAt.UTC().Format("2006-01-02T15:04:05.000Z"),
		"limits":      limits,
		"edition":     c.Edition,
		"licenseId":   c.LicenseID,
		"customer":    c.Customer,
	}
}

func TestParity(t *testing.T) {
	data, err := os.ReadFile("testdata/fixtures.json")
	if err != nil {
		t.Fatal(err)
	}
	var file fixtureFile
	if err := json.Unmarshal(data, &file); err != nil {
		t.Fatal(err)
	}
	keys, err := jwk.Parse(file.PublicJwks)
	if err != nil {
		t.Fatal(err)
	}
	if len(file.Cases) < 25 {
		t.Fatalf("only %d cases", len(file.Cases))
	}
	for _, item := range file.Cases {
		now, err := time.Parse(time.RFC3339Nano, item.Options.Now)
		if err != nil {
			t.Fatalf("%s: %v", item.Name, err)
		}
		got := asJSON(Verify(item.Token, Options{
			Module:         item.Options.Module,
			OrgID:          item.Options.OrgID,
			InstallationID: item.Options.InstallationID,
			Now:            now,
			TestKeys:       keys,
		}))
		want, _ := json.Marshal(item.Expected)
		have, _ := json.Marshal(got)
		if string(want) != string(have) {
			t.Errorf("%s:\n want %s\n have %s", item.Name, want, have)
		}
	}
}

func TestProductKeys(t *testing.T) {
	data, err := os.ReadFile("testdata/fixtures.json")
	if err != nil {
		t.Fatal(err)
	}
	var file struct {
		PublicJwks json.RawMessage `json:"publicJwks"`
		Cases      []struct {
			Token   string `json:"token"`
			Options struct {
				Module string `json:"module"`
				OrgID  string `json:"orgId"`
				Now    string `json:"now"`
			} `json:"options"`
		} `json:"cases"`
	}
	if err := json.Unmarshal(data, &file); err != nil {
		t.Fatal(err)
	}
	keys, err := jwk.Parse(file.PublicJwks)
	if err != nil {
		t.Fatal(err)
	}
	first := file.Cases[0]
	now, _ := time.Parse(time.RFC3339Nano, first.Options.Now)
	options := Options{Module: first.Options.Module, OrgID: first.Options.OrgID, Now: now}
	if check := Verify(first.Token, options); check.Licensed || check.Reason != "unknown-signer" {
		t.Fatalf("with no keys, want unknown-signer, got %+v", check)
	}
	options.Keys = keys
	if check := Verify(first.Token, options); !check.Licensed {
		t.Fatalf("with the product's keys, want licensed, got %+v", check)
	}
}

func TestStageBoundaries(t *testing.T) {
	end := time.Date(2027, 6, 1, 0, 0, 0, 0, time.UTC)
	terms := Terms{EndsAt: end, GraceDays: 0, ReadOnlyDays: 0}
	if stage, _ := Stage(terms, end); stage != "locked" {
		t.Fatalf("grace 0 and read-only 0 should lock at the end, got %s", stage)
	}
	if stage, next := Stage(Terms{}, end); stage != "active" || !next.IsZero() {
		t.Fatalf("no end should be active forever, got %s", stage)
	}
}
