package lake

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"

	"github.com/stellar/go-stellar-sdk/xdr"
)

const (
	// servers share one code for every bad request, so only the text tells a
	// ledger outside their range apart
	outOfRangeText = "latest ledger"
	// keeps a broken server from filling memory; real replies are a few megabytes
	maxRPCResponse = 256 << 20
)

// RPCClient reads recent ledgers from a Stellar RPC server, which keeps
// about the last seven days.
type RPCClient struct {
	url        string
	httpClient *http.Client
}

// NewRPCClient targets the Stellar RPC server at url.
func NewRPCClient(url string, httpClient *http.Client) *RPCClient {
	return &RPCClient{url: url, httpClient: httpClient}
}

type rpcResponse struct {
	Result struct {
		Ledgers []struct {
			Sequence    uint32 `json:"sequence"`
			MetadataXDR string `json:"metadataXdr"`
		} `json:"ledgers"`
	} `json:"result"`
	Error *struct {
		Code    int    `json:"code"`
		Message string `json:"message"`
	} `json:"error"`
}

// FetchLedger returns the close meta of one ledger after checking its header
// hash and transaction results. Neither covers diagnostic events, so callers
// must compare servers to trust those. It returns an error wrapping
// ErrNotYetPublished when the server does not hold the sequence.
func (c *RPCClient) FetchLedger(ctx context.Context, sequence uint32) (*xdr.LedgerCloseMeta, error) {
	body := fmt.Sprintf(`{"jsonrpc":"2.0","id":1,"method":"getLedgers","params":{"startLedger":%d,"pagination":{"limit":1}}}`, sequence)
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.url, bytes.NewBufferString(body))
	if err != nil {
		return nil, fmt.Errorf("build rpc request for ledger %d: %w", sequence, err)
	}
	req.Header.Set("Content-Type", "application/json")

	resp, err := c.httpClient.Do(req)
	if err != nil {
		return nil, fmt.Errorf("rpc ledger %d: %w", sequence, err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("rpc ledger %d: unexpected status %s", sequence, resp.Status)
	}

	var decoded rpcResponse
	if err := json.NewDecoder(io.LimitReader(resp.Body, maxRPCResponse)).Decode(&decoded); err != nil {
		return nil, fmt.Errorf("rpc ledger %d: decode response: %w", sequence, err)
	}
	if decoded.Error != nil {
		if strings.Contains(decoded.Error.Message, outOfRangeText) {
			return nil, fmt.Errorf("rpc ledger %d: %w", sequence, ErrNotYetPublished)
		}
		return nil, fmt.Errorf("rpc ledger %d: error %d: %s", sequence, decoded.Error.Code, decoded.Error.Message)
	}
	if len(decoded.Result.Ledgers) == 0 {
		return nil, fmt.Errorf("rpc ledger %d: %w", sequence, ErrNotYetPublished)
	}

	var meta xdr.LedgerCloseMeta
	if err := xdr.SafeUnmarshalBase64(decoded.Result.Ledgers[0].MetadataXDR, &meta); err != nil {
		return nil, fmt.Errorf("rpc ledger %d: decode meta: %w", sequence, err)
	}
	if err := checkHeader(sequence, meta); err != nil {
		return nil, fmt.Errorf("rpc ledger %d: %w", sequence, err)
	}
	return &meta, nil
}

func checkHeader(sequence uint32, meta xdr.LedgerCloseMeta) error {
	entry := meta.LedgerHeaderHistoryEntry()
	if got := uint32(entry.Header.LedgerSeq); got != sequence {
		return fmt.Errorf("server returned ledger %d", got)
	}
	header, err := entry.Header.MarshalBinary()
	if err != nil {
		return fmt.Errorf("encode header: %w", err)
	}
	if sha256.Sum256(header) != entry.Hash {
		return fmt.Errorf("header does not match its hash")
	}
	set := xdr.TransactionResultSet{Results: make([]xdr.TransactionResultPair, meta.CountTransactions())}
	for i := range set.Results {
		set.Results[i] = meta.TransactionResultPair(i)
	}
	results, err := set.MarshalBinary()
	if err != nil {
		return fmt.Errorf("encode results: %w", err)
	}
	if sha256.Sum256(results) != entry.Header.TxSetResultHash {
		return fmt.Errorf("results do not match the header")
	}
	return nil
}
