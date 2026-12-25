package extract

import (
	"bytes"
	"context"
	"encoding/hex"
	"encoding/json"
	"math"
	"net/http"
	"net/http/httptest"
	"os"
	"strconv"
	"testing"
	"time"

	"github.com/stellar/go-stellar-sdk/strkey"
	"github.com/stellar/go-stellar-sdk/xdr"

	"github.com/soroscan-io/soroscan/indexer/internal/lake"
)

func boolVal(v bool) xdr.ScVal {
	return xdr.ScVal{Type: xdr.ScValTypeScvBool, B: &v}
}

func voidVal() xdr.ScVal {
	return xdr.ScVal{Type: xdr.ScValTypeScvVoid}
}

func u32Val(v uint32) xdr.ScVal {
	u := xdr.Uint32(v)
	return xdr.ScVal{Type: xdr.ScValTypeScvU32, U32: &u}
}

func u64Val(v uint64) xdr.ScVal {
	u := xdr.Uint64(v)
	return xdr.ScVal{Type: xdr.ScValTypeScvU64, U64: &u}
}

func i128Val(hi int64, lo uint64) xdr.ScVal {
	parts := xdr.Int128Parts{Hi: xdr.Int64(hi), Lo: xdr.Uint64(lo)}
	return xdr.ScVal{Type: xdr.ScValTypeScvI128, I128: &parts}
}

func u128Val(hi, lo uint64) xdr.ScVal {
	parts := xdr.UInt128Parts{Hi: xdr.Uint64(hi), Lo: xdr.Uint64(lo)}
	return xdr.ScVal{Type: xdr.ScValTypeScvU128, U128: &parts}
}

func bytesVal(v []byte) xdr.ScVal {
	b := xdr.ScBytes(v)
	return xdr.ScVal{Type: xdr.ScValTypeScvBytes, Bytes: &b}
}

func strVal(v string) xdr.ScVal {
	s := xdr.ScString(v)
	return xdr.ScVal{Type: xdr.ScValTypeScvString, Str: &s}
}

func symVal(v string) xdr.ScVal {
	s := xdr.ScSymbol(v)
	return xdr.ScVal{Type: xdr.ScValTypeScvSymbol, Sym: &s}
}

func vecVal(vals ...xdr.ScVal) xdr.ScVal {
	vec := xdr.ScVec(vals)
	p := &vec
	return xdr.ScVal{Type: xdr.ScValTypeScvVec, Vec: &p}
}

func mapVal(entries ...xdr.ScMapEntry) xdr.ScVal {
	m := xdr.ScMap(entries)
	p := &m
	return xdr.ScVal{Type: xdr.ScValTypeScvMap, Map: &p}
}

func accountVal(t *testing.T, address string) xdr.ScVal {
	t.Helper()
	id, err := xdr.AddressToAccountId(address)
	if err != nil {
		t.Fatalf("decode account address %s: %v", address, err)
	}
	addr := xdr.ScAddress{Type: xdr.ScAddressTypeScAddressTypeAccount, AccountId: &id}
	return xdr.ScVal{Type: xdr.ScValTypeScvAddress, Address: &addr}
}

const testAccount = "GC6ZEX4LRNXAZZ75X3II7HTMOTCE2LOXXQLG7CULAWN6RI3NTMBPINN2"

func TestEncodeArgs(t *testing.T) {
	tests := []struct {
		name string
		data xdr.ScVal
		want string
	}{
		{"vec of values", vecVal(u32Val(1), symVal("a"), strVal("b")), `[1,"a","b"]`},
		{"empty vec", vecVal(), `[]`},
		{"single value wraps", u64Val(7), `[7]`},
		{"void wraps", voidVal(), `[null]`},
		{"bool", vecVal(boolVal(true), boolVal(false)), `[true,false]`},
		{"u64 at int64 limit stays numeric", u64Val(math.MaxInt64), `[9223372036854775807]`},
		{"u64 past int64 becomes string", u64Val(math.MaxUint64), `["18446744073709551615"]`},
		{"i128 negative", i128Val(-1, 5), `["-18446744073709551611"]`},
		{"u128 small still string", u128Val(0, 42), `["42"]`},
		{"bytes lowercase hex", bytesVal([]byte{0xDE, 0xAD, 0xBE, 0xEF}), `["deadbeef"]`},
		{"address strkey", accountVal(t, testAccount), `["` + testAccount + `"]`},
		{"nested vec", vecVal(vecVal(u32Val(1), u32Val(2))), `[[1,2]]`},
		{
			"map with stringified keys",
			mapVal(
				xdr.ScMapEntry{Key: symVal("k"), Val: u32Val(1)},
				xdr.ScMapEntry{Key: u32Val(2), Val: boolVal(true)},
			),
			`[{"k":1,"2":true}]`,
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got := encodeArgs(tt.data)
			if string(got) != tt.want {
				t.Errorf("encodeArgs = %s, want %s", got, tt.want)
			}
			if !json.Valid(got) {
				t.Errorf("encodeArgs produced invalid JSON: %s", got)
			}
		})
	}
}

func fnCallEvent(contractID [32]byte, function string, data xdr.ScVal) xdr.DiagnosticEvent {
	return xdr.DiagnosticEvent{
		InSuccessfulContractCall: true,
		Event: xdr.ContractEvent{
			Type: xdr.ContractEventTypeDiagnostic,
			Body: xdr.ContractEventBody{
				V: 0,
				V0: &xdr.ContractEventV0{
					Topics: []xdr.ScVal{symVal("fn_call"), bytesVal(contractID[:]), symVal(function)},
					Data:   data,
				},
			},
		},
	}
}

func TestExtractV1(t *testing.T) {
	var contractID [32]byte
	contractID[31] = 7
	var txHash xdr.Hash
	txHash[0] = 0xAB

	otherEvent := xdr.DiagnosticEvent{
		InSuccessfulContractCall: true,
		Event: xdr.ContractEvent{
			Type: xdr.ContractEventTypeDiagnostic,
			Body: xdr.ContractEventBody{
				V:  0,
				V0: &xdr.ContractEventV0{Topics: []xdr.ScVal{symVal("core_metrics"), symVal("read_entry")}, Data: u64Val(3)},
			},
		},
	}

	sorobanTx := xdr.TransactionResultMeta{
		Result: xdr.TransactionResultPair{
			TransactionHash: txHash,
			Result:          xdr.TransactionResult{FeeCharged: 12345},
		},
		TxApplyProcessing: xdr.TransactionMeta{
			V: 3,
			V3: &xdr.TransactionMetaV3{
				SorobanMeta: &xdr.SorobanTransactionMeta{
					DiagnosticEvents: []xdr.DiagnosticEvent{
						otherEvent, // must be passed over: not a fn_call
						fnCallEvent(contractID, "transfer", vecVal(u32Val(9))),
						fnCallEvent(contractID, "sub_call", voidVal()), // nested call; must not become a second invocation
					},
				},
			},
		},
	}
	classicTx := xdr.TransactionResultMeta{
		TxApplyProcessing: xdr.TransactionMeta{V: 2, V2: &xdr.TransactionMetaV2{}},
	}

	meta := xdr.LedgerCloseMeta{V: 1, V1: &xdr.LedgerCloseMetaV1{
		TxProcessing: []xdr.TransactionResultMeta{classicTx, sorobanTx},
	}}
	meta.V1.LedgerHeader.Header.LedgerSeq = 100
	meta.V1.LedgerHeader.Header.ScpValue.CloseTime = 1700000000

	result, err := Extract(&meta)
	if err != nil {
		t.Fatalf("Extract: %v", err)
	}
	if result.Sequence != 100 {
		t.Errorf("Sequence = %d, want 100", result.Sequence)
	}
	if want := time.Unix(1700000000, 0).UTC(); !result.ClosedAt.Equal(want) {
		t.Errorf("ClosedAt = %v, want %v", result.ClosedAt, want)
	}
	if result.TxCount != 2 {
		t.Errorf("TxCount = %d, want 2", result.TxCount)
	}
	if len(result.Invocations) != 1 {
		t.Fatalf("Invocations = %d, want 1", len(result.Invocations))
	}

	inv := result.Invocations[0]
	wantContract, err := strkey.Encode(strkey.VersionByteContract, contractID[:])
	if err != nil {
		t.Fatalf("encode contract strkey: %v", err)
	}
	if inv.ContractID != wantContract {
		t.Errorf("ContractID = %s, want %s", inv.ContractID, wantContract)
	}
	if inv.TxHash != [32]byte(txHash) {
		t.Errorf("TxHash = %x, want %x", inv.TxHash, txHash)
	}
	if inv.Ledger != 100 {
		t.Errorf("Ledger = %d, want 100", inv.Ledger)
	}
	if inv.Function != "transfer" {
		t.Errorf("Function = %s, want transfer", inv.Function)
	}
	if string(inv.ArgsJSON) != "[9]" {
		t.Errorf("ArgsJSON = %s, want [9]", inv.ArgsJSON)
	}
	if inv.FeeCharged != 12345 {
		t.Errorf("FeeCharged = %d, want 12345", inv.FeeCharged)
	}
}

func TestExtractV0(t *testing.T) {
	meta := xdr.LedgerCloseMeta{V: 0, V0: &xdr.LedgerCloseMetaV0{
		TxProcessing: make([]xdr.TransactionResultMeta, 3),
	}}
	meta.V0.LedgerHeader.Header.LedgerSeq = 42
	meta.V0.LedgerHeader.Header.ScpValue.CloseTime = 1500000000

	result, err := Extract(&meta)
	if err != nil {
		t.Fatalf("Extract: %v", err)
	}
	if result.Sequence != 42 || result.TxCount != 3 || len(result.Invocations) != 0 {
		t.Errorf("result = %+v, want sequence 42, 3 txs, no invocations", result)
	}
}

func TestGoldenLedger64146320(t *testing.T) {
	if os.Getenv("GOLDEN_LEDGER") != "1" {
		t.Skip("set GOLDEN_LEDGER=1 to fetch the golden ledger from the public archive")
	}

	const sequence = uint32(64146320)
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()

	client := lake.NewClient(lake.DefaultBaseURL, &http.Client{Timeout: 2 * time.Minute})
	meta, err := client.FetchLedger(ctx, sequence)
	if err != nil {
		t.Fatalf("FetchLedger(%d): %v", sequence, err)
	}

	result, err := Extract(meta)
	if err != nil {
		t.Fatalf("Extract: %v", err)
	}
	if result.Sequence != sequence {
		t.Fatalf("Sequence = %d, want %d", result.Sequence, sequence)
	}

	rawHash, err := hex.DecodeString("5d1d4ed5b69092b55d485191b021ccb2904740cd3c27c8b1be89da7f7cb836bf")
	if err != nil {
		t.Fatalf("decode expected tx hash: %v", err)
	}
	var wantHash [32]byte
	copy(wantHash[:], rawHash)

	var inv *Invocation
	for i := range result.Invocations {
		if result.Invocations[i].TxHash == wantHash {
			inv = &result.Invocations[i]
			break
		}
	}
	if inv == nil {
		t.Fatalf("no invocation with tx hash %x among %d invocations", wantHash, len(result.Invocations))
	}

	if inv.Function != "harvest" {
		t.Errorf("Function = %q, want %q", inv.Function, "harvest")
	}
	if want := "CD4GFK2QTDSRDMWX375D5LU55CMY2HUNPFYIZLXASHLEUBDBIVG6SFT4"; inv.ContractID != want {
		t.Errorf("ContractID = %s, want %s", inv.ContractID, want)
	}
	if inv.FeeCharged != 35603 {
		t.Errorf("FeeCharged = %d, want 35603", inv.FeeCharged)
	}

	var compact bytes.Buffer
	if err := json.Compact(&compact, inv.ArgsJSON); err != nil {
		t.Fatalf("compact ArgsJSON %s: %v", inv.ArgsJSON, err)
	}
	want := `["GC6ZEX4LRNXAZZ75X3II7HTMOTCE2LOXXQLG7CULAWN6RI3NTMBPINN2",[179395,179396,179397,179398,179399]]`
	if compact.String() != want {
		t.Errorf("ArgsJSON = %s, want %s", compact.String(), want)
	}
}

func TestExtractAcrossProtocol30(t *testing.T) {
	// the archive objects the lake package pins by sha256; close times, tx
	// counts and the sampled fees match Horizon for the same ledgers
	server := httptest.NewServer(http.FileServer(http.Dir("../lake/testdata")))
	defer server.Close()
	client := lake.NewClient(server.URL, server.Client())

	tests := []struct {
		sequence    uint32
		closedAt    string
		txCount     int
		invocations int
		sample      string
		contractID  string
		function    string
		feeCharged  int64
	}{
		{65633432, "2026-11-23T17:00:06Z", 594, 35, "8e0180f7bd35f855efb85237df6320ce8473a9bf744e98427492ba3d3a376ed2", "CA6XIZJXNW7ZTWGSA6VYQDTEUW3ZDAEPMA7YSONIQJZ4CWDIBZ5A2ZRF", "sm", 61261},
		{65633433, "2026-11-23T17:00:11Z", 414, 85, "886ab8a1c1d2b576c7bc38cdaf0aab847107c465dd942ea52b4c6aba2b3732c5", "CBGSBKYMYO6OMGHQXXNOBRGVUDFUDVC2XLC3SXON5R2SNXILR7XCKKY3", "harvest", 17208},
		{65633434, "2026-11-23T17:00:16Z", 520, 64, "05966a2b0a4dc818ba0419bd5e0e970871b756bd64d973d3d42793b2ac53e59b", "CBGSBKYMYO6OMGHQXXNOBRGVUDFUDVC2XLC3SXON5R2SNXILR7XCKKY3", "harvest", 17208},
	}
	for _, tt := range tests {
		t.Run(strconv.FormatUint(uint64(tt.sequence), 10), func(t *testing.T) {
			meta, err := client.FetchLedger(context.Background(), tt.sequence)
			if err != nil {
				t.Fatalf("FetchLedger(%d): %v", tt.sequence, err)
			}
			result, err := Extract(meta)
			if err != nil {
				t.Fatalf("Extract: %v", err)
			}
			if result.Sequence != tt.sequence {
				t.Errorf("Sequence = %d, want %d", result.Sequence, tt.sequence)
			}
			if got := result.ClosedAt.Format(time.RFC3339); got != tt.closedAt {
				t.Errorf("ClosedAt = %s, want %s", got, tt.closedAt)
			}
			if result.TxCount != tt.txCount {
				t.Errorf("TxCount = %d, want %d", result.TxCount, tt.txCount)
			}
			if len(result.Invocations) != tt.invocations {
				t.Errorf("Invocations = %d, want %d", len(result.Invocations), tt.invocations)
			}

			var inv *Invocation
			for i := range result.Invocations {
				if hex.EncodeToString(result.Invocations[i].TxHash[:]) == tt.sample {
					inv = &result.Invocations[i]
					break
				}
			}
			if inv == nil {
				t.Fatalf("no invocation with tx hash %s", tt.sample)
			}
			if inv.ContractID != tt.contractID || inv.Function != tt.function || inv.FeeCharged != tt.feeCharged {
				t.Errorf("invocation = %s %s fee %d, want %s %s fee %d", inv.ContractID, inv.Function, inv.FeeCharged, tt.contractID, tt.function, tt.feeCharged)
			}
			if !json.Valid(inv.ArgsJSON) {
				t.Errorf("ArgsJSON is not valid JSON: %s", inv.ArgsJSON)
			}
		})
	}
}

func TestExtractMuxedContractArgument(t *testing.T) {
	// constructed meta: none of the archived fixtures passes a muxed
	// contract to a call, so the address is the SEP-23 test vector whose
	// mux id sets the top bit of the u64
	const muxedContract = "WA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJVAAAAAAAAAAAACWJY"
	decoded, err := strkey.DecodeMuxedContract(muxedContract)
	if err != nil {
		t.Fatalf("decode %s: %v", muxedContract, err)
	}
	address := xdr.ScAddress{
		Type: xdr.ScAddressTypeScAddressTypeMuxedContract,
		MuxedContract: &xdr.MuxedContract{
			Id:         xdr.Uint64(decoded.ID()),
			ContractId: xdr.ContractId(decoded.Contract()),
		},
	}
	argument := xdr.ScVal{Type: xdr.ScValTypeScvAddress, Address: &address}

	var contractID [32]byte
	contractID[31] = 9
	built := xdr.TransactionMeta{V: 4, V4: &xdr.TransactionMetaV4{
		SorobanMeta:      &xdr.SorobanTransactionMetaV2{},
		DiagnosticEvents: []xdr.DiagnosticEvent{fnCallEvent(contractID, "transfer", vecVal(argument, u32Val(1)))},
	}}
	raw, err := built.MarshalBinary()
	if err != nil {
		t.Fatalf("marshal tx meta: %v", err)
	}
	var applyMeta xdr.TransactionMeta
	if err := applyMeta.UnmarshalBinary(raw); err != nil { // the archive hands extract decoded bytes, not built structs
		t.Fatalf("unmarshal tx meta: %v", err)
	}

	meta := xdr.LedgerCloseMeta{V: 2, V2: &xdr.LedgerCloseMetaV2{
		TxProcessing: []xdr.TransactionResultMetaV1{{TxApplyProcessing: applyMeta}},
	}}
	result, err := Extract(&meta)
	if err != nil {
		t.Fatalf("Extract: %v", err)
	}
	if len(result.Invocations) != 1 {
		t.Fatalf("Invocations = %d, want 1", len(result.Invocations))
	}
	if got, want := string(result.Invocations[0].ArgsJSON), `["`+muxedContract+`",1]`; got != want {
		t.Errorf("ArgsJSON = %s, want %s", got, want)
	}
}

func TestUnknownMetaVersionIsAnError(t *testing.T) {
	meta := &xdr.LedgerCloseMeta{V: 1, V1: &xdr.LedgerCloseMetaV1{
		TxProcessing: []xdr.TransactionResultMeta{{TxApplyProcessing: xdr.TransactionMeta{V: 5}}},
	}}
	if _, err := Extract(meta); err == nil {
		t.Error("Extract accepted transaction meta version 5")
	}
	if _, err := OmitsDiagnostics(meta); err == nil {
		t.Error("OmitsDiagnostics accepted transaction meta version 5")
	}
}

func TestOmitsDiagnosticsOnlyExpectsThemFromContractCalls(t *testing.T) {
	event := xdr.DiagnosticEvent{}
	call := xdr.OperationResultTr{Type: xdr.OperationTypeInvokeHostFunction, InvokeHostFunctionResult: &xdr.InvokeHostFunctionResult{}}
	extend := xdr.OperationResultTr{Type: xdr.OperationTypeExtendFootprintTtl, ExtendFootprintTtlResult: &xdr.ExtendFootprintTtlResult{}}
	restore := xdr.OperationResultTr{Type: xdr.OperationTypeRestoreFootprint, RestoreFootprintResult: &xdr.RestoreFootprintResult{}}
	tests := []struct {
		name      string
		operation xdr.OperationResultTr
		events    []xdr.DiagnosticEvent
		want      bool
	}{
		{"call with events", call, []xdr.DiagnosticEvent{event}, false},
		{"call without events", call, nil, true},
		{"storage extension without events", extend, nil, false},
		{"storage restore without events", restore, nil, false},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			results := []xdr.OperationResult{{Code: xdr.OperationResultCodeOpInner, Tr: &tt.operation}}
			meta := &xdr.LedgerCloseMeta{V: 1, V1: &xdr.LedgerCloseMetaV1{TxProcessing: []xdr.TransactionResultMeta{{
				Result: xdr.TransactionResultPair{Result: xdr.TransactionResult{
					Result: xdr.TransactionResultResult{Code: xdr.TransactionResultCodeTxSuccess, Results: &results},
				}},
				TxApplyProcessing: xdr.TransactionMeta{V: 4, V4: &xdr.TransactionMetaV4{
					SorobanMeta:      &xdr.SorobanTransactionMetaV2{},
					DiagnosticEvents: tt.events,
				}},
			}}}}
			got, err := OmitsDiagnostics(meta)
			if err != nil || got != tt.want {
				t.Errorf("OmitsDiagnostics = %v, %v, want %v", got, err, tt.want)
			}
		})
	}
}
