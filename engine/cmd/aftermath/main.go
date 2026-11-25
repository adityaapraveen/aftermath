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
	ctx, cancel := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer cancel()
	if err := command().ExecuteContext(ctx); err != nil {
		fmt.Fprintln(os.Stderr, "aftermath:", err)
		var threshold violations
		if errors.As(err, &threshold) {
			os.Exit(1)
		}
		os.Exit(2)
	}
}

func command() *cobra.Command {
	root := &cobra.Command{Use: "aftermath", Short: "Know what breaks next.", SilenceUsage: true, SilenceErrors: true}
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
	root.AddCommand(scanCommand(), runnerCommand())
	return root
}

type localConfig struct {
	Targets []contract.Target `json:"targets"`
}

func scanCommand() *cobra.Command {
	var format, failOn, path, configFile, domain, product, release string
	var timeout time.Duration
	var concurrency int
	var offline bool
	scan := &cobra.Command{Use: "scan", Short: "Inspect TLS certificates and software lifecycles", Args: cobra.NoArgs}
	scan.PersistentFlags().StringVar(&format, "format", "text", "text or json")
	scan.PersistentFlags().StringVar(&failOn, "fail-on", "", "low, medium, high or critical")
	scan.PersistentFlags().DurationVar(&timeout, "timeout", 20*time.Second, "timeout per scan")
	scan.PersistentFlags().IntVar(&concurrency, "concurrency", 4, "number of concurrent scan operations")
	scan.PersistentFlags().BoolVar(&offline, "offline", false, "output discovered targets without network calls")
	scan.Flags().StringVar(&configFile, "config", "", "JSON configuration file")
	scan.Flags().StringVar(&path, "path", "", "directory to inspect for pinned runtimes")
	lifecycle := &cobra.Command{Use: "lifecycle", Short: "Inspect a runtime or discover pinned runtimes", Args: cobra.NoArgs}
	lifecycle.Flags().StringVar(&path, "path", "", "directory to inspect")
	lifecycle.Flags().StringVar(&product, "product", "", "software product slug")
	lifecycle.Flags().StringVar(&release, "version", "", "numeric release version")
	tlsCmd := &cobra.Command{Use: "tls", Short: "Inspect a public TLS endpoint on port 443", Args: cobra.NoArgs}
	tlsCmd.Flags().StringVar(&domain, "domain", "", "fully qualified hostname")
	run := func(cmd *cobra.Command, _ []string) error {
		if (format != "text" && format != "json") || concurrency < 1 || concurrency > 16 || timeout <= 0 || timeout > time.Minute {
			return errors.New("invalid format, timeout, or concurrency")
		}
		if failOn != "" && severityOrdinal(failOn) == 0 {
			return errors.New("invalid failure threshold")
		}
		if offline && failOn != "" {
			return errors.New("offline discovery cannot evaluate a failure threshold")
		}
		var targets []contract.Target
		switch cmd.Name() {
		case "tls":
			host, err := security.Host(domain)
			if err != nil {
				return err
			}
			targets = append(targets, contract.Target{Kind: "domain", Host: host})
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
			discovered, err := scanner.Discover(path)
			if err != nil {
				return err
			}
			targets = append(targets, discovered...)
		}
		if len(targets) > 100 {
			return errors.New("scan configuration exceeded 100 targets")
		}
		for i := range targets {
			switch targets[i].Kind {
			case "domain":
				host, err := security.Host(targets[i].Host)
				if err != nil || targets[i].Product != "" || targets[i].Version != "" {
					return errors.New("invalid domain target")
				}
				targets[i].Host = host
			case "software":
				if targets[i].Host != "" || targets[i].Product == "" || targets[i].Version == "" {
					return errors.New("invalid software target")
				}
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
				cmd.Println("No pinned runtimes discovered.")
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
	scan.RunE, lifecycle.RunE, tlsCmd.RunE = run, run, run
	scan.AddCommand(tlsCmd, lifecycle)
	return scan
}

func loadConfig(path string) (_ localConfig, err error) {
	var config localConfig
	file, err := os.Open(path)
	if err != nil {
		return config, err
	}
	defer func() { err = errors.Join(err, file.Close()) }()
	info, err := file.Stat()
	if err != nil {
		return config, err
	}
	if !info.Mode().IsRegular() || info.Size() > 32768 {
		return config, errors.New("configuration must be a regular file under 32 KiB")
	}
	decoder := json.NewDecoder(io.LimitReader(file, 32769))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&config); err != nil {
		return config, err
	}
	var extra any
	if err := decoder.Decode(&extra); !errors.Is(err, io.EOF) {
		return config, errors.New("configuration must contain one JSON document")
	}
	return config, nil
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
	var api string
	options := runner.Options{}
	start := &cobra.Command{Use: "start", Short: "Claim jobs and upload observations", Args: cobra.NoArgs, RunE: func(cmd *cobra.Command, _ []string) error {
		client, err := runner.New(api, os.Getenv("AFTERMATH_RUNNER_TOKEN"))
		if err != nil {
			return err
		}
		return client.Run(cmd.Context(), scanner.New().Scan, options, slog.New(slog.NewJSONHandler(cmd.ErrOrStderr(), nil)))
	}}
	start.Flags().StringVar(&api, "api", os.Getenv("AFTERMATH_API_URL"), "Aftermath API origin")
	start.Flags().BoolVar(&options.Once, "once", false, "drain currently available jobs and exit")
	start.Flags().IntVar(&options.MaxJobs, "max-jobs", 0, "exit after this many jobs (0 is unlimited)")
	start.Flags().IntVar(&options.Concurrency, "concurrency", 1, "concurrent leases (1 or 2)")
	start.Flags().DurationVar(&options.PollInterval, "poll", 30*time.Second, "idle poll interval")
	start.Flags().DurationVar(&options.Timeout, "timeout", 30*time.Second, "per-job scan timeout (up to 60s)")
	root.AddCommand(start)
	return root
}

func targetLabel(target contract.Target) string {
	if target.Kind == "domain" {
		return target.Host
	}
	return target.Product + " " + target.Version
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
