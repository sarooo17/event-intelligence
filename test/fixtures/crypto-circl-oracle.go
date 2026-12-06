// Test-only, independent ML-DSA-65 implementation via Cloudflare CIRCL.
// Reads public verification inputs, emits public test evidence only.
package main

import (
	"crypto/rand"
	"encoding/json"
	"fmt"
	"io"
	"os"

	"github.com/cloudflare/circl/sign/mldsa/mldsa65"
)

type sample struct {
	PublicKey []byte `json:"publicKey"`
	Message []byte `json:"message"`
	Signature []byte `json:"signature"`
}

func run() error {
	var input sample
	data, err := io.ReadAll(io.LimitReader(os.Stdin, 1024*1024+1))
	if err != nil || len(data) > 1024*1024 {
		return fmt.Errorf("invalid input size")
	}
	if err := json.Unmarshal(data, &input); err != nil {
		return err
	}
	if len(input.PublicKey) != mldsa65.PublicKeySize ||
		len(input.Signature) != mldsa65.SignatureSize || len(input.Message) == 0 {
		return fmt.Errorf("wrong ML-DSA-65 sample size")
	}
	var pk mldsa65.PublicKey
	if err := pk.UnmarshalBinary(input.PublicKey); err != nil {
		return err
	}
	// The message is the exact EI envelope transcript, pure ML-DSA with
	// empty context. Do not call Node/OpenSSL or reconstruct EI policy.
	if !mldsa65.Verify(&pk, input.Message, nil, input.Signature) {
		return fmt.Errorf("CIRCL rejected EI signature")
	}
	badMessage := append([]byte(nil), input.Message...)
	badMessage[0] ^= 1
	badSignature := append([]byte(nil), input.Signature...)
	badSignature[0] ^= 1
	if mldsa65.Verify(&pk, badMessage, nil, input.Signature) ||
		mldsa65.Verify(&pk, input.Message, nil, badSignature) ||
		mldsa65.Verify(&pk, input.Message, []byte("different-context"), input.Signature) {
		return fmt.Errorf("CIRCL accepted modified input")
	}

	// Reverse direction: independent fresh key and signature. Only public
	// key and signature leave the process, never private key material.
	pub, secret, err := mldsa65.GenerateKey(rand.Reader)
	if err != nil {
		return err
	}
	signature := make([]byte, mldsa65.SignatureSize)
	if err := mldsa65.SignTo(secret, input.Message, nil, true, signature); err != nil {
		return err
	}
	raw, err := pub.MarshalBinary()
	if err != nil {
		return err
	}
	return json.NewEncoder(os.Stdout).Encode(sample{PublicKey:raw, Message:input.Message, Signature:signature})
}

func main() {
	if err := run(); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}
