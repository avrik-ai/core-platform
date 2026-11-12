package licensing

import (
	_ "embed"
	"fmt"

	"github.com/lestrrat-go/jwx/v3/jwk"
)

// keysJSON is Avrik's license public keys. src/server/license/keys.ts carries the same set, and a test checks that
// they match. Keys are only added, so keys signed earlier stay valid.
//
//go:embed keys.json
var keysJSON []byte

var avrikKeys = mustParseKeys(keysJSON)

func mustParseKeys(data []byte) jwk.Set {
	set, err := jwk.Parse(data)
	if err != nil {
		panic(fmt.Sprintf("license: keys.json: %v", err))
	}
	return set
}

// AvrikKeys returns Avrik's embedded license public keys.
func AvrikKeys() jwk.Set { return avrikKeys }
