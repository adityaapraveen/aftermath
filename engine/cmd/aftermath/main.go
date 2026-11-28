package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"os"
	"os/signal"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/spf13/cobra"

	"github.com/adityaapraveen/aftermath/engine/internal/contract"
	"github.com/adityaapraveen/aftermath/engine/internal/runner"
	"github.com/adityaapraveen/aftermath/engine/internal/scanner"
	"github.com/adityaapraveen/aftermath/engine/internal/security"
)

var version = "dev"

type violations struct{}

func (violations) Error() string { return "findings met the configured failure threshold" }

func main() {
	os.Exit(run())
}

func run() int {
	ctx, cancel := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer cancel()
	stopTelemetry, err := startTelemetry(ctx)
	if err != nil {
		slog.Warn("OpenTelemetry exporter setup failed")
	} else {
		defer func() {
			if err := stopTelemetry(); err != nil {
				slog.Warn("OpenTelemetry exporter could not flush before shutdown")
			}
		}()
	}
	if err := command().ExecuteContext(ctx); err != nil {
		fmt.Fprintln(os.Stderr, "aftermath:", err)
		var threshold violations
		if errors.As(err, &threshold) {
			return 1
		}
		return 2
	}
	return 0
}

func command() *cobra.Command {
	root := &cobra.Command{Use: "aftermath", Short: "Know what breaks next.", SilenceUsage: true, SilenceErrors: true}
	root.SetOut(os.Stdout)
	root.AddCommand(&cobra.Command{Use: "version", Args: cobra.NoArgs, Run: func(cmd *cobra.Command, _ []string) { cmd.Println(version) }})
	root.AddCommand(&cobra.Command{Use: "init", Short: "Create a local scan configuration", Args: cobra.NoArgs, RunE: func(cmd *cobra.Command, _ []string) error {
		f, err := os.OpenFile(".aftermath.json", os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
		if err != nil {
			return err
		}
		writeErr := json.NewEncoder(f).Encode(localConfig{Targets: []contract.Target{}})
		closeErr := f.Close()
		if err := errors.Join(writeErr, closeErr); err != nil {
			return err
		}
		cmd.Println("Created .aftermath.json")
		return nil
	}})
	root.AddCommand(scanCommand(), runnerCommand(), loginCommand(), runnerStartCommand(true), reportCommand())
	return root
}

type localConfig struct {
	Targets []contract.Target `json:"targets"`
}

func scanCommand() *cobra.Command {
	var format, failOn, path, configFile, domain, product, release, ecosystem, dependency, expression, timezone string
	var expected, fields []string
	var route string
	var status int
	var duration, maxRuntime, completionDeadline, minInterval, windowDays int
	var overlap bool
	var timeout time.Duration
	var concurrency int
	var offline bool
	scan := &cobra.Command{Use: "scan", Short: "Inspect registered infrastructure and maintenance policies", Args: cobra.NoArgs}
	scan.PersistentFlags().StringVar(&format, "format", "text", "text, json or sarif")
	scan.PersistentFlags().StringVar(&failOn, "fail-on", "", "low, medium, high or critical")
	scan.PersistentFlags().DurationVar(&timeout, "timeout", 20*time.Second, "timeout per scan")
	scan.PersistentFlags().IntVar(&concurrency, "concurrency", 4, "number of concurrent scan operations")
	scan.PersistentFlags().BoolVar(&offline, "offline", false, "output discovered targets without network calls")
	scan.Flags().StringVar(&configFile, "config", "", "JSON configuration file")
	scan.Flags().StringVar(&path, "path", "", "directory to inspect for pinned runtimes, dependencies and cron schedules")
	lifecycle := &cobra.Command{Use: "lifecycle", Short: "Inspect a runtime or discover pinned runtimes", Args: cobra.NoArgs}
	lifecycle.Flags().StringVar(&path, "path", "", "directory to inspect")
	lifecycle.Flags().StringVar(&product, "product", "", "software product slug")
	lifecycle.Flags().StringVar(&release, "version", "", "numeric release version")
	tlsCmd := &cobra.Command{Use: "tls", Short: "Inspect a public TLS endpoint on port 443", Args: cobra.NoArgs}
	tlsCmd.Flags().StringVar(&domain, "domain", "", "fully qualified hostname")
	dns := &cobra.Command{Use: "dns", Short: "Compare public DNS answers", Args: cobra.NoArgs}
	dns.Flags().StringVar(&domain, "domain", "", "fully qualified hostname")
	dns.Flags().StringSliceVar(&expected, "expected", nil, "expected DNS record types")
	dependencies := &cobra.Command{Use: "dependencies", Short: "Check pinned dependencies for published advisories", Args: cobra.NoArgs}
	dependencies.Flags().StringVar(&path, "path", "", "directory containing dependency manifests")
	dependencies.Flags().StringVar(&ecosystem, "ecosystem", "npm", "npm or Go")
	dependencies.Flags().StringVar(&dependency, "package", "", "dependency package or Go module")
	dependencies.Flags().StringVar(&release, "version", "", "exact release version")
	cronCmd := &cobra.Command{Use: "cron", Short: "Simulate timezone-aware cron executions", Args: cobra.NoArgs}
	cronCmd.Flags().StringVar(&expression, "expression", "", "standard five-field cron expression")
	cronCmd.Flags().StringVar(&timezone, "timezone", "UTC", "IANA timezone")
	cronCmd.Flags().IntVar(&duration, "duration", 0, "configured run time in minutes")
	cronCmd.Flags().IntVar(&maxRuntime, "max-runtime", 0, "maximum runtime in minutes")
	cronCmd.Flags().IntVar(&completionDeadline, "complete-within", 0, "completion deadline in minutes after a scheduled start")
	cronCmd.Flags().IntVar(&minInterval, "min-interval", 0, "minimum permitted time between starts in minutes")
	cronCmd.Flags().IntVar(&windowDays, "window", 0, "number of days to simulate, defaults to 90")
	cronCmd.Flags().BoolVar(&overlap, "allow-overlap", false, "scheduler permits concurrent execution")
	cronCmd.Flags().StringVar(&path, "path", "", "inspect a crontab or GitHub Actions/Kubernetes YAML file or directory")
	cronCmd.AddCommand(cronConflictsCommand(&format, &failOn, &timeout))
	apiCmd := &cobra.Command{Use: "api", Short: "Read a contract over pinned public HTTPS", Args: cobra.NoArgs}
	apiCmd.Flags().StringVar(&domain, "domain", "", "existing public API hostname")
	apiCmd.Flags().StringVar(&route, "path", "/health", "read-only API path")
	apiCmd.Flags().IntVar(&status, "status", 200, "expected HTTP status")
	apiCmd.Flags().StringSliceVar(&fields, "field", nil, "expected JSON fields as name:type")
	run := func(cmd *cobra.Command, _ []string) error {
		if (format != "text" && format != "json" && format != "sarif") || concurrency < 1 || concurrency > 16 || timeout <= 0 || timeout > time.Minute {
			return errors.New("invalid format, timeout, or concurrency")
		}
		if failOn != "" && severityOrdinal(failOn) == 0 {
			return errors.New("invalid failure threshold")
		}
		if offline && (failOn != "" || format == "sarif") {
			return errors.New("offline discovery cannot evaluate findings or produce SARIF")
		}
		var targets []contract.Target
		switch cmd.Name() {
		case "tls", "dns":
			host, err := security.Host(domain)
			if err != nil {
				return err
			}
			if cmd.Name() == "dns" {
				targets = append(targets, contract.Target{Kind: "dns", Host: host, Expected: expected})
			} else {
				targets = append(targets, contract.Target{Kind: "domain", Host: host})
			}
		case "dependencies":
			if path != "" && (dependency != "" || release != "") {
				return errors.New("use --path or supply a package and exact version")
			}
			if path == "" {
				targets = append(targets, contract.Target{Kind: "dependency", Ecosystem: ecosystem, Package: dependency, Version: release})
			}
		case "api":
			parsed := []contract.Field{}
			for _, field := range fields {
				name, kind, ok := strings.Cut(field, ":")
				if !ok {
					return errors.New("expected a JSON field as name:type")
				}
				parsed = append(parsed, contract.Field{Name: name, Type: kind})
			}
			targets = append(targets, contract.Target{Kind: "api", Host: domain, Path: route, ExpectedStatus: status, Fields: &parsed})
		case "cron":
			if path != "" && expression != "" {
				return errors.New("use --path or --expression")
			}
			if path == "" {
				targets = append(targets, contract.Target{Kind: "cron", Expression: expression, Timezone: timezone, DurationMinutes: &duration, AllowOverlap: &overlap,
					MaxRuntimeMinutes: maxRuntime, CompletionDeadlineMinutes: completionDeadline, MinIntervalMinutes: minInterval, WindowDays: windowDays})
			}
		case "lifecycle":
			if product != "" || release != "" {
				if path != "" || product == "" || release == "" {
					return errors.New("use --path or supply both --product and --version")
				}
				targets = append(targets, contract.Target{Kind: "software", Product: product, Version: release})
			}
		case "scan":
			if configFile == "" && path == "" {
				path = "."
			}
			if configFile != "" {
				config, err := loadConfig(configFile)
				if err != nil {
					return err
				}
				targets = append(targets, config.Targets...)
			}
		}
		if path != "" {
			var discovered []contract.Target
			var err error
			switch cmd.Name() {
			case "dependencies":
				discovered, err = scanner.DiscoverDependencies(path)
			case "cron":
				discovered, err = scanner.DiscoverCron(path)
				for i := range discovered {
					entry := &discovered[i]
					if cmd.Flags().Changed("duration") {
						entry.DurationMinutes = &duration
					}
					if cmd.Flags().Changed("timezone") {
						entry.Timezone = timezone
					}
					if cmd.Flags().Changed("allow-overlap") {
						entry.AllowOverlap = &overlap
					}
					entry.MaxRuntimeMinutes, entry.CompletionDeadlineMinutes = maxRuntime, completionDeadline
					entry.MinIntervalMinutes, entry.WindowDays = minInterval, windowDays
				}
			case "scan":
				for _, discover := range []func(string) ([]contract.Target, error){scanner.Discover, scanner.DiscoverDependencies, scanner.DiscoverCron} {
					items, discoveryErr := discover(path)
					if discoveryErr != nil {
						return discoveryErr
					}
					discovered = append(discovered, items...)
				}
			default:
				discovered, err = scanner.Discover(path)
			}
			if err != nil {
				return err
			}
			targets = append(targets, discovered...)
		}
		if len(targets) > 500 {
			return errors.New("scan configuration exceeded 500 targets")
		}
		for i := range targets {
			switch targets[i].Kind {
			case "domain", "dns":
				host, err := security.Host(targets[i].Host)
				if err != nil || targets[i].Product != "" || targets[i].Version != "" {
					return errors.New("invalid domain target")
				}
				targets[i].Host = host
			case "software":
				if targets[i].Host != "" || targets[i].Product == "" || targets[i].Version == "" {
					return errors.New("invalid software target")
				}
			case "cron", "dependency", "credential", "api", "api_lifecycle":
			default:
				return errors.New("unknown scan target kind")
			}
		}
		if offline {
			if targets == nil {
				targets = []contract.Target{}
			}
			if format == "json" {
				return json.NewEncoder(cmd.OutOrStdout()).Encode(targets)
			}
			for _, target := range targets {
				cmd.Println(targetLabel(target))
			}
			if len(targets) == 0 {
				cmd.Println("No scan targets discovered.")
			}
			return nil
		}
		if len(targets) == 0 {
			return errors.New("no scan targets found")
		}
		reports := scanTargets(cmd.Context(), targets, concurrency, timeout)
		if format == "json" {
			encoder := json.NewEncoder(cmd.OutOrStdout())
			encoder.SetIndent("", "  ")
			if err := encoder.Encode(reports); err != nil {
				return err
			}
		} else if format == "sarif" {
			if err := writeSARIF(cmd.OutOrStdout(), path, reports); err != nil {
				return err
			}
		} else {
			for _, report := range reports {
				printReport(cmd, report)
			}
		}
		var failed, exceeded bool
		for _, report := range reports {
			failed = failed || report.Outcome == "failed"
			exceeded = exceeded || failOn != "" && reportSeverity(report) >= severityOrdinal(failOn)
		}
		if failed {
			return errors.New("one or more scan operations failed")
		}
		if exceeded {
			return violations{}
		}
		return nil
	}
	for _, cmd := range []*cobra.Command{tlsCmd, lifecycle, dns, dependencies, cronCmd, apiCmd} {
		cmd.RunE = run
		scan.AddCommand(cmd)
	}
	scan.RunE = run
	return scan
}

func loadConfig(path string) (localConfig, error) {
	var config localConfig
	err := readScanConfig(path, &config)
	return config, err
}

func readScanConfig(path string, config any) (err error) {
	file, err := os.Open(path)
	if err != nil {
		return err
	}
	defer func() { err = errors.Join(err, file.Close()) }()
	info, err := file.Stat()
	if err != nil {
		return err
	}
	if !info.Mode().IsRegular() || info.Size() > 32768 {
		return errors.New("configuration must be a regular file under 32 KiB")
	}
	decoder := json.NewDecoder(io.LimitReader(file, 32769))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(config); err != nil {
		return err
	}
	var extra any
	if err := decoder.Decode(&extra); !errors.Is(err, io.EOF) {
		return errors.New("configuration must contain one JSON document")
	}
	return nil
}

func scanTargets(ctx context.Context, targets []contract.Target, concurrency int, timeout time.Duration) []contract.Report {
	engine := scanner.New()
	reports := make([]contract.Report, len(targets))
	jobs := make(chan int)
	var workers sync.WaitGroup
	for range min(concurrency, len(targets)) {
		workers.Go(func() {
			for index := range jobs {
				scanCtx, cancel := context.WithTimeout(ctx, timeout)
				reports[index] = engine.Scan(scanCtx, targets[index])
				cancel()
			}
		})
	}
	for i := range targets {
		jobs <- i
	}
	close(jobs)
	workers.Wait()
	return reports
}

func runnerCommand() *cobra.Command {
	root := &cobra.Command{Use: "runner", Short: "Run the scoped scan worker"}
	root.AddCommand(runnerStartCommand(false))
	return root
}

func runnerStartCommand(once bool) *cobra.Command {
	var api string
	options := runner.Options{Once: once}
	start := &cobra.Command{Use: "start", Short: "Claim jobs and upload observations", Args: cobra.NoArgs, RunE: func(cmd *cobra.Command, _ []string) error {
		client, err := runner.New(api, os.Getenv("AFTERMATH_RUNNER_TOKEN"))
		if err != nil {
			return err
		}
		return client.Run(cmd.Context(), scanner.New().Scan, options, slog.New(slog.NewJSONHandler(cmd.ErrOrStderr(), nil)))
	}}
	start.Flags().StringVar(&api, "api", os.Getenv("AFTERMATH_API_URL"), "Aftermath API origin")
	if once {
		start.Use = "sync"
		start.Short = "Run queued workspace scans and upload observations, then exit"
	} else {
		start.Flags().BoolVar(&options.Once, "once", false, "drain currently available jobs and exit")
	}
	start.Flags().IntVar(&options.MaxJobs, "max-jobs", 0, "exit after this many jobs (0 is unlimited)")
	start.Flags().IntVar(&options.Concurrency, "concurrency", 1, "concurrent leases (1 or 2)")
	start.Flags().DurationVar(&options.PollInterval, "poll", 30*time.Second, "idle poll interval")
	start.Flags().DurationVar(&options.Timeout, "timeout", 30*time.Second, "per-job scan timeout (up to 60s)")
	return start
}

func targetLabel(target contract.Target) string {
	switch target.Kind {
	case "domain", "dns":
		return target.Host
	case "dependency":
		if target.Relationship != "" {
			return target.Package + " " + target.Version + " (" + target.Relationship + ")"
		}
		return target.Package + " " + target.Version
	case "api":
		return target.Host + target.Path
	case "api_lifecycle":
		return target.Provider + " " + target.Version
	case "credential":
		return target.Label
	case "cron":
		return target.Expression + " (" + target.Timezone + ")"
	default:
		return target.Product + " " + target.Version
	}
}

func printReport(cmd *cobra.Command, report contract.Report) {
	cmd.Printf("%s · %s\n", targetLabel(report.Target), report.Detector)
	if report.Outcome == "failed" {
		cmd.Printf("  Error: %s\n", report.Error)
		return
	}
	switch value := report.Observation.(type) {
	case contract.Certificate:
		cmd.Printf("  Validation: %s | expiry: %s\n  Issuer: %s\n  SHA-256: %s\n", value.Validation, value.ExpiresAt.Format(time.RFC3339),
			strings.Map(func(r rune) rune {
				if r < 32 || r == 127 {
					return -1
				}
				return r
			}, value.Issuer), value.Fingerprint)
		if reportSeverity(report) > 0 && value.Validation == "valid" {
			cmd.Println("  Check renewal and confirm the replacement certificate before this deadline.")
		}
	case contract.DNS:
		for _, answer := range value.Answers {
			cmd.Printf("  %s %-5s status=%d records=%d\n", answer.Resolver, answer.Type, answer.Status, answer.Count)
		}
	case contract.Dependency:
		cmd.Printf("  Published advisory matches: %d\n", len(value.Advisories))
		for _, id := range value.Advisories {
			cmd.Printf("  https://osv.dev/vulnerability/%s\n", id)
		}
		if value.Deprecation != "" {
			cmd.Println("  This npm release is deprecated.")
		}
		if value.Upstream != nil {
			if value.Upstream.UpgradeVersion != "" {
				cmd.Printf("  Newer registry default: %s\n", value.Upstream.UpgradeVersion)
			}
			if value.Upstream.PublishedAt != nil {
				cmd.Printf("  Release published: %s\n", value.Upstream.PublishedAt.Format(time.DateOnly))
			}
			if value.Upstream.GitHubRepo != "" {
				cmd.Printf("  Source repository: https://github.com/%s\n", value.Upstream.GitHubRepo)
			}
			if value.Upstream.Archived != nil && *value.Upstream.Archived {
				cmd.Println("  The mapped source repository is archived.")
			}
		}
	case contract.Cron:
		cmd.Printf("  %d preview executions, %d skipped times, %d repeated times\n", len(value.Next), len(value.Gaps), len(value.Repeats))
		for _, at := range value.Next {
			cmd.Printf("  %s\n", at.Format(time.RFC3339))
		}
		if value.OverlapAt != nil {
			cmd.Printf("  First predicted overlap: %s\n", value.OverlapAt.Format(time.RFC3339))
		}
		for _, policy := range []struct {
			label string
			at    *time.Time
		}{
			{"expected to exceed runtime limit", value.RuntimeLimitAt},
			{"expected to miss completion deadline", value.CompletionDeadlineAt},
			{"starts closer together than allowed", value.FrequencyLimitAt},
		} {
			if policy.at != nil {
				cmd.Printf("  %s: %s\n", policy.label, policy.at.Format(time.RFC3339))
			}
		}
	case contract.API:
		cmd.Printf("  Status: %d | content type: %s | JSON: %s\n", value.Status, value.ContentType, value.Shape)
		for _, field := range value.Fields {
			cmd.Printf("  %s: %s\n", field.Name, field.Type)
		}
		if value.SunsetAt != nil {
			cmd.Printf("  Sunset: %s\n", value.SunsetAt.Format(time.RFC3339))
		}
	case contract.Credential:
		cmd.Printf("  Rotation deadline: %s\n", value.ExpiresAt.Format(time.DateOnly))
	case contract.APILifecycle:
		cmd.Printf("  Published sunset: %s | verified: %s | source: %s\n", value.SunsetAt.Format(time.DateOnly), report.Target.VerifiedOn, report.Target.Source)
	case contract.Release:
		cmd.Printf("  Release cycle: %s | source: %s\n", value.Cycle, value.Source)
		if value.SupportEndsAt != nil {
			cmd.Printf("  End of support: %s\n", value.SupportEndsAt.Format(time.DateOnly))
		}
		if value.ActiveSupportEndsAt != nil {
			cmd.Printf("  End of active support: %s\n", value.ActiveSupportEndsAt.Format(time.DateOnly))
		}
		if value.SupportEnded {
			cmd.Println("  Unsupported upstream. Review the vendor's upgrade path.")
		}
	}
}

func severityOrdinal(value string) int {
	switch value {
	case "low":
		return 1
	case "medium":
		return 2
	case "high":
		return 3
	case "critical":
		return 4
	default:
		return 0
	}
}

func reportSeverity(report contract.Report) int {
	const day = 24 * time.Hour
	switch value := report.Observation.(type) {
	case contract.APILifecycle:
		if !value.SunsetAt.After(report.ObservedAt) {
			return 3
		}
		if value.SunsetAt.Sub(report.ObservedAt) <= 90*day {
			return 2
		}
	case contract.Certificate:
		remaining := value.ExpiresAt.Sub(report.ObservedAt)
		switch {
		case value.Validation != "valid" || remaining <= day:
			return 4
		case remaining <= 7*day:
			return 3
		case remaining <= 14*day:
			return 2
		case remaining <= 30*day:
			return 1
		}
	case contract.Dependency:
		if len(value.Advisories) > 0 {
			return 3
		}
		if value.Deprecation != "" || value.Upstream != nil && value.Upstream.Archived != nil && *value.Upstream.Archived {
			return 2
		}
	case contract.Cron:
		if len(value.Gaps)+len(value.Repeats) > 0 || value.OverlapAt != nil || value.RuntimeLimitAt != nil ||
			value.CompletionDeadlineAt != nil || value.FrequencyLimitAt != nil {
			return 2
		}
	case contract.DNS:
		missing, total := 0, 0
		for _, answer := range value.Answers {
			if answer.AliasIssue != "" {
				return 3
			}
			if answer.Type != "A" || answer.Status < 0 {
				continue
			}
			total++
			if answer.Status != 0 {
				missing++
			}
		}
		if missing == 2 {
			return 3
		}
		if total == 2 && missing == 1 {
			return 2
		}
	case contract.API:
		if value.Status != report.Target.ExpectedStatus || (value.ContentType != "application/json" && !strings.HasSuffix(value.ContentType, "+json")) {
			return 3
		}
		if report.Target.Fields != nil {
			if len(value.Fields) != len(*report.Target.Fields) {
				return 3
			}
			for i, field := range *report.Target.Fields {
				if value.Fields[i] != field {
					return 3
				}
			}
		}
		if value.SunsetAt != nil && value.SunsetAt.Sub(report.ObservedAt) <= 90*day {
			return 2
		}
	case contract.Credential:
		remaining := value.ExpiresAt.Sub(report.ObservedAt)
		switch {
		case remaining <= day:
			return 4
		case remaining <= 7*day:
			return 3
		case remaining <= 30*day:
			return 2
		}
	case contract.Release:
		grade := 0
		for _, policy := range []struct {
			known, ended bool
			date         *time.Time
			endedGrade   int
		}{
			{value.SupportKnown, value.SupportEnded, value.SupportEndsAt, 3},
			{value.ActiveSupportKnown, value.ActiveSupportEnded, value.ActiveSupportEndsAt, 2},
		} {
			if !policy.known {
				continue
			}
			switch {
			case policy.ended || policy.date != nil && !policy.date.After(report.ObservedAt):
				grade = max(grade, policy.endedGrade)
			case policy.date != nil && policy.date.Sub(report.ObservedAt) <= 30*day:
				grade = max(grade, 2)
			case policy.date != nil && policy.date.Sub(report.ObservedAt) <= 90*day:
				grade = max(grade, 1)
			}
		}
		return grade
	}
	return 0
}
