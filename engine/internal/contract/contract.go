package contract

import "time"

const Version = 1

// Location is local discovery provenance. Runner reports use the claim's wire target.
type Location struct {
	Path string
	Line int
}

type Target struct {
	Kind                      string   `json:"kind"`
	Host                      string   `json:"host,omitempty"`
	Product                   string   `json:"product,omitempty"`
	Version                   string   `json:"version,omitempty"`
	Expected                  []string `json:"expected,omitempty"`
	Ecosystem                 string   `json:"ecosystem,omitempty"`
	Package                   string   `json:"package,omitempty"`
	Relationship              string   `json:"relationship,omitempty"`
	Expression                string   `json:"expression,omitempty"`
	Timezone                  string   `json:"timezone,omitempty"`
	DurationMinutes           *int     `json:"durationMinutes,omitempty"`
	AllowOverlap              *bool    `json:"allowOverlap,omitempty"`
	MaxRuntimeMinutes         int      `json:"maxRuntimeMinutes,omitempty"`
	CompletionDeadlineMinutes int      `json:"completionDeadlineMinutes,omitempty"`
	MinIntervalMinutes        int      `json:"minIntervalMinutes,omitempty"`
	WindowDays                int      `json:"windowDays,omitempty"`
	Path                      string   `json:"path,omitempty"`
	Provider                  string   `json:"provider,omitempty"`
	ExpectedStatus            int      `json:"expectedStatus,omitempty"`
	Fields                    *[]Field `json:"fields,omitempty"`
	SunsetDate                string   `json:"sunsetDate,omitempty"`
	VerifiedOn                string   `json:"verifiedOn,omitempty"`
	Source                    string   `json:"source,omitempty"`
	Label                     string   `json:"label,omitempty"`
	ExpiresOn                 string   `json:"expiresOn,omitempty"`
	Location                  Location `json:"-"`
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

type DNS struct {
	Kind    string      `json:"kind"`
	Answers []DNSAnswer `json:"answers"`
}

type DNSAnswer struct {
	Resolver      string   `json:"resolver"`
	Type          string   `json:"type"`
	Status        int      `json:"status"`
	Authenticated bool     `json:"authenticated"`
	Count         int      `json:"count"`
	Digest        string   `json:"digest"`
	MinTTL        *int     `json:"minTTL"`
	Records       []string `json:"records"`
	AliasIssue    string   `json:"aliasIssue,omitempty"`
}

type Dependency struct {
	Kind              string              `json:"kind"`
	Advisories        []string            `json:"advisories"`
	Truncated         bool                `json:"truncated"`
	Deprecation       string              `json:"deprecation,omitempty"`
	MetadataAvailable bool                `json:"metadataAvailable"`
	Upstream          *DependencyUpstream `json:"upstream,omitempty"`
}

type DependencyUpstream struct {
	PublishedAt    *time.Time `json:"publishedAt,omitempty"`
	UpgradeVersion string     `json:"upgradeVersion,omitempty"`
	GitHubRepo     string     `json:"githubRepo,omitempty"`
	Archived       *bool      `json:"archived,omitempty"`
	LastPushAt     *time.Time `json:"lastPushAt,omitempty"`
}

type Cron struct {
	Kind                 string      `json:"kind"`
	Next                 []time.Time `json:"next"`
	HorizonDays          int         `json:"horizonDays"`
	OverlapAt            *time.Time  `json:"overlapAt,omitempty"`
	RuntimeLimitAt       *time.Time  `json:"runtimeLimitAt,omitempty"`
	CompletionDeadlineAt *time.Time  `json:"completionDeadlineAt,omitempty"`
	FrequencyLimitAt     *time.Time  `json:"frequencyLimitAt,omitempty"`
	TightestGapMinutes   *float64    `json:"tightestGapMinutes"`
	Gaps                 []time.Time `json:"gaps"`
	Repeats              []time.Time `json:"repeats"`
}

type Field struct {
	Name string `json:"name"`
	Type string `json:"type"`
}
type API struct {
	Kind         string     `json:"kind"`
	Status       int        `json:"status"`
	ContentType  string     `json:"contentType"`
	Shape        string     `json:"shape"`
	Fields       []Field    `json:"fields"`
	SunsetAt     *time.Time `json:"sunsetAt,omitempty"`
	DeprecatedAt *time.Time `json:"deprecatedAt,omitempty"`
}
type Credential struct {
	Kind      string    `json:"kind"`
	ExpiresAt time.Time `json:"expiresAt"`
}
type APILifecycle struct {
	Kind     string    `json:"kind"`
	SunsetAt time.Time `json:"sunsetAt"`
}
