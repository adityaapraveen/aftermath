package contract

import "time"

const Version = 1

type Target struct {
	Kind    string `json:"kind"`
	Host    string `json:"host,omitempty"`
	Product string `json:"product,omitempty"`
	Version string `json:"version,omitempty"`
}

type Claim struct {
	Version      int    `json:"version"`
	ID           string `json:"id"`
	LeaseToken   string `json:"leaseToken"`
	LeaseSeconds int    `json:"leaseSeconds"`
	Target       Target `json:"target"`
}

type Report struct {
	Version     int       `json:"version"`
	Detector    string    `json:"detector"`
	Target      Target    `json:"target"`
	ObservedAt  time.Time `json:"observedAt"`
	DurationMS  int64     `json:"durationMs"`
	Outcome     string    `json:"outcome"`
	Observation any       `json:"observation,omitempty"`
	Error       string    `json:"error,omitempty"`
}

type Certificate struct {
	Kind        string    `json:"kind"`
	Issuer      string    `json:"issuer"`
	Subject     string    `json:"subject"`
	SANs        []string  `json:"sans"`
	Serial      string    `json:"serial"`
	Fingerprint string    `json:"fingerprint"`
	IssuedAt    time.Time `json:"issuedAt"`
	ExpiresAt   time.Time `json:"expiresAt"`
	Validation  string    `json:"validation"`
}

type Release struct {
	Kind                string     `json:"kind"`
	Cycle               string     `json:"cycle"`
	SupportKnown        bool       `json:"supportKnown"`
	SupportEnded        bool       `json:"supportEnded"`
	SupportEndsAt       *time.Time `json:"supportEndsAt"`
	ActiveSupportKnown  bool       `json:"activeSupportKnown"`
	ActiveSupportEnded  bool       `json:"activeSupportEnded"`
	ActiveSupportEndsAt *time.Time `json:"activeSupportEndsAt"`
	Source              string     `json:"source"`
	FetchedAt           time.Time  `json:"fetchedAt"`
}
