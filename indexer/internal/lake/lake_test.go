package lake

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"testing"

	"github.com/klauspost/compress/zstd"
	"github.com/stellar/go-stellar-sdk/xdr"
)

func TestObjectKey(t *testing.T) {
	tests := []struct {
		name     string
		sequence uint32
		want     string
	}{
		{"first partition", 3, "FFFFFFFF--0-63999/FFFFFFFC--3.xdr.zst"},
		{"mainnet ledger", 64146320, "FC2D7BFF--64128000-64191999/FC2D346F--64146320.xdr.zst"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := ObjectKey(tt.sequence); got != tt.want {
				t.Errorf("ObjectKey(%d) = %q, want %q", tt.sequence, got, tt.want)
			}
		})
	}
}

func TestFetchLedger(t *testing.T) {
	const sequence = uint32(5)
	batch := xdr.LedgerCloseMetaBatch{
		StartSequence: xdr.Uint32(sequence),
		EndSequence:   xdr.Uint32(sequence),
		LedgerCloseMetas: []xdr.LedgerCloseMeta{{
			V:  0,
			V0: &xdr.LedgerCloseMetaV0{},
		}},
	}
	batch.LedgerCloseMetas[0].V0.LedgerHeader.Header.LedgerSeq = xdr.Uint32(sequence)

	raw, err := batch.MarshalBinary()
	if err != nil {
		t.Fatalf("marshal batch: %v", err)
	}
	var compressed bytes.Buffer
	writer, err := zstd.NewWriter(&compressed)
	if err != nil {
		t.Fatalf("new zstd writer: %v", err)
	}
	if _, err := writer.Write(raw); err != nil {
		t.Fatalf("compress batch: %v", err)
	}
	if err := writer.Close(); err != nil {
		t.Fatalf("close zstd writer: %v", err)
	}

	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/"+ObjectKey(sequence) {
			http.NotFound(w, r)
			return
		}
		w.Write(compressed.Bytes())
	}))
	defer server.Close()

	client := NewClient(server.URL, server.Client())

	meta, err := client.FetchLedger(context.Background(), sequence)
	if err != nil {
		t.Fatalf("FetchLedger(%d): %v", sequence, err)
	}
	if got := uint32(meta.V0.LedgerHeader.Header.LedgerSeq); got != sequence {
		t.Errorf("ledger sequence = %d, want %d", got, sequence)
	}

	_, err = client.FetchLedger(context.Background(), sequence+1)
	if !errors.Is(err, ErrNotYetPublished) {
		t.Errorf("FetchLedger(%d) error = %v, want ErrNotYetPublished", sequence+1, err)
	}
}

// unmodified pubnet objects from the public archive, kept under their
// archive keys: 65633432 applies the protocol 30 upgrade, so 65633433 is
// the first header with the millisecond close value
var archiveLedgers = []struct {
	sequence   uint32
	sha256     string
	ledgerHash string
	closeValue xdr.StellarValueType
}{
	{65633432, "7eb3662b9b8188759367aa57b547f07e2aabaefc73ad89bd47cd2d46cddff205", "1800a6fe13f744ef688a55ad1b9fa71022ad5e4ec7e97d8b9b84c98b8c6a8eb4", xdr.StellarValueTypeStellarValueSigned},
	{65633433, "db55a36ee7e50980b602107f8b8878ae9b7feabca50363a40f8bff187126319b", "624bd68b972b79ec0c7d5ad18e6c6c7133b35f9bbb94eefb271292834c42db07", xdr.StellarValueTypeStellarValueSignedMs},
	{65633434, "d679a11cb8df399c8bd43bc7c6d5e32fa1e136c5e8cd526f0ddb09c1aa7d2d86", "ce5f6f645fc9b5473308a7e26ecec3ed443016f1e361c2303aacc3b57cbf06c3", xdr.StellarValueTypeStellarValueSignedMs},
}

func TestFetchLedgerAcrossProtocol30(t *testing.T) {
	server := httptest.NewServer(http.FileServer(http.Dir("testdata")))
	defer server.Close()
	client := NewClient(server.URL, server.Client())

	for _, tt := range archiveLedgers {
		t.Run(strconv.FormatUint(uint64(tt.sequence), 10), func(t *testing.T) {
			raw, err := os.ReadFile(filepath.Join("testdata", ObjectKey(tt.sequence)))
			if err != nil {
				t.Fatalf("read fixture: %v", err)
			}
			if sum := sha256.Sum256(raw); hex.EncodeToString(sum[:]) != tt.sha256 {
				t.Fatalf("fixture sha256 = %x, want %s", sum, tt.sha256)
			}

			meta, err := client.FetchLedger(context.Background(), tt.sequence)
			if err != nil {
				t.Fatalf("FetchLedger(%d): %v", tt.sequence, err)
			}
			v2, ok := meta.GetV2()
			if !ok {
				t.Fatalf("close meta version = %d, want 2", meta.V)
			}
			entry := v2.LedgerHeader
			if got := uint32(entry.Header.LedgerSeq); got != tt.sequence {
				t.Errorf("ledger sequence = %d, want %d", got, tt.sequence)
			}
			if got := hex.EncodeToString(entry.Hash[:]); got != tt.ledgerHash {
				t.Errorf("ledger hash = %s, want %s", got, tt.ledgerHash)
			}
			if got := entry.Header.LedgerVersion; got != 30 {
				t.Errorf("protocol = %d, want 30", got)
			}
			if got := entry.Header.ScpValue.Ext.V; got != tt.closeValue {
				t.Errorf("close value type = %s, want %s", got, tt.closeValue)
			}
		})
	}
}
