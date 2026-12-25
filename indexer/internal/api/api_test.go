package api

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/soroscan-io/soroscan/indexer/internal/icons"
	"github.com/soroscan-io/soroscan/indexer/internal/store"
)

type stubStore struct {
	fresh store.Freshness
}

func (stubStore) TransactionsByContract(context.Context, string, *store.Cursor, int, store.TransactionFilter) (store.Page, error) {
	return store.Page{}, nil
}

func (stubStore) LedgerStats(context.Context, uint32) (store.LedgerStats, error) {
	return store.LedgerStats{}, nil
}

func (s stubStore) Freshness(context.Context) (store.Freshness, error) {
	return s.fresh, nil
}

type stubIcons struct {
	body        []byte
	contentType string
	meta        icons.Meta
	err         error
}

func (s stubIcons) Icon(context.Context, string, string) ([]byte, string, error) {
	return s.body, s.contentType, s.err
}

func (s stubIcons) Meta(context.Context, string, string) (icons.Meta, error) {
	return s.meta, s.err
}

func (s stubIcons) Cached() []icons.CachedIcon {
	return nil
}

func TestAssetIconRoute(t *testing.T) {
	issuer := "G" + strings.Repeat("A", 55)
	get := func(h *Handler, path string) *httptest.ResponseRecorder {
		recorder := httptest.NewRecorder()
		h.Routes().ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, path, nil))
		return recorder
	}

	served := get(New(stubStore{}, stubIcons{body: []byte("png"), contentType: "image/png"}),
		"/assets/AQUA/"+issuer+"/icon")
	if served.Code != http.StatusOK || served.Body.String() != "png" {
		t.Fatalf("status %d body %q", served.Code, served.Body.String())
	}
	if served.Header().Get("Content-Type") != "image/png" ||
		served.Header().Get("Cache-Control") != "public, max-age=86400" {
		t.Fatalf("unexpected headers: %v", served.Header())
	}

	missing := get(New(stubStore{}, stubIcons{err: icons.ErrNoIcon}),
		"/assets/AQUA/"+issuer+"/icon")
	if missing.Code != http.StatusNotFound ||
		missing.Header().Get("Cache-Control") != "public, max-age=3600" {
		t.Fatalf("miss: status %d headers %v", missing.Code, missing.Header())
	}

	invalid := get(New(stubStore{}, stubIcons{}), "/assets/not-a-code!/"+issuer+"/icon")
	if invalid.Code != http.StatusBadRequest {
		t.Fatalf("invalid code: status %d", invalid.Code)
	}
}

func TestAssetMetaRoute(t *testing.T) {
	issuer := "G" + strings.Repeat("A", 55)
	get := func(h *Handler, path string) *httptest.ResponseRecorder {
		recorder := httptest.NewRecorder()
		h.Routes().ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, path, nil))
		return recorder
	}

	meta := icons.Meta{Name: "Aquarius", Description: "the aqua token", Domain: "aqua.network", Icon: true}
	served := get(New(stubStore{}, stubIcons{meta: meta}), "/assets/AQUA/"+issuer+"/meta")
	if served.Code != http.StatusOK {
		t.Fatalf("status %d body %q", served.Code, served.Body.String())
	}
	body := served.Body.String()
	for _, fragment := range []string{`"name":"Aquarius"`, `"domain":"aqua.network"`, `"icon":true`} {
		if !strings.Contains(body, fragment) {
			t.Fatalf("body %q lacks %q", body, fragment)
		}
	}
	if served.Header().Get("Cache-Control") != "public, max-age=3600" ||
		served.Header().Get("Access-Control-Allow-Origin") != "*" {
		t.Fatalf("unexpected headers: %v", served.Header())
	}

	missing := get(New(stubStore{}, stubIcons{err: icons.ErrNoMeta}), "/assets/AQUA/"+issuer+"/meta")
	if missing.Code != http.StatusNotFound ||
		missing.Header().Get("Cache-Control") != "public, max-age=3600" {
		t.Fatalf("miss: status %d headers %v", missing.Code, missing.Header())
	}

	invalid := get(New(stubStore{}, stubIcons{}), "/assets/AQUA/not-an-issuer/meta")
	if invalid.Code != http.StatusBadRequest {
		t.Fatalf("invalid issuer: status %d", invalid.Code)
	}
}

func TestParseCursor(t *testing.T) {
	hash := strings.Repeat("ab", 32)
	tests := []struct {
		name         string
		input        string
		ledger       uint32
		continueScan bool
		ok           bool
	}{
		{"row cursor", "64193215-" + hash, 64193215, false, true},
		{"bare ledger", "64193215", 64193215, false, true},
		{"scan cursor", "scan-64193215", 64193215, true, true},
		{"scan with hash is contradictory", "scan-64193215-" + hash, 0, false, false},
		{"zero ledger", "0", 0, false, false},
		{"not a cursor", "garbage", 0, false, false},
		{"short hash", "1-abcd", 0, false, false},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			cursor, continueScan, ok := parseCursor(tt.input)
			if ok != tt.ok {
				t.Fatalf("ok = %v, want %v", ok, tt.ok)
			}
			if !tt.ok {
				return
			}
			if cursor.Ledger != tt.ledger {
				t.Fatalf("ledger = %d, want %d", cursor.Ledger, tt.ledger)
			}
			if continueScan != tt.continueScan {
				t.Fatalf("continueScan = %v, want %v", continueScan, tt.continueScan)
			}
		})
	}
}

func TestStatusReportsHowFarBehindTheIndexIs(t *testing.T) {
	get := func(fresh store.Freshness) *httptest.ResponseRecorder {
		recorder := httptest.NewRecorder()
		New(stubStore{fresh: fresh}, stubIcons{}).Routes().ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, "/status", nil))
		return recorder
	}

	served := get(store.Freshness{LastLedger: 65633433, ClosedAt: time.Now().Add(-time.Hour)})
	var body statusOut
	if err := json.Unmarshal(served.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if body.LastLedger != 65633433 || body.BehindSeconds < 3600 || body.BehindSeconds > 3660 {
		t.Errorf("status = %+v", body)
	}
	if empty := get(store.Freshness{}); empty.Code != http.StatusServiceUnavailable {
		t.Errorf("empty index: status %d", empty.Code)
	}
}
