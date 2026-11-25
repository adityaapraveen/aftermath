package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"time"

	"github.com/spf13/cobra"

	"github.com/adityaapraveen/aftermath/engine/internal/contract"
	"github.com/adityaapraveen/aftermath/engine/internal/runner"
)

func loginCommand() *cobra.Command {
	var api string
	cmd := &cobra.Command{Use: "login", Short: "Verify the current workspace runner credential", Args: cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			client, err := runner.New(api, os.Getenv("AFTERMATH_RUNNER_TOKEN"))
			if err != nil {
				return err
			}
			session, err := client.Verify(cmd.Context())
			if err == nil {
				cmd.Printf("Authenticated runner %s for workspace %s\n", session.ID, session.WorkspaceID)
			}
			return err
		},
	}
	cmd.Flags().StringVar(&api, "api", os.Getenv("AFTERMATH_API_URL"), "Aftermath API origin")
	return cmd
}

func reportCommand() *cobra.Command {
	return &cobra.Command{Use: "report [scan.json|-]", Short: "Read the summary of a saved JSON scan", Args: cobra.MaximumNArgs(1),
		RunE: func(cmd *cobra.Command, args []string) error {
			input := cmd.InOrStdin()
			if len(args) == 1 && args[0] != "-" {
				file, err := os.Open(args[0])
				if err != nil {
					return err
				}
				defer func() { _ = file.Close() }()
				input = file
			}
			return summarize(input, cmd.OutOrStdout())
		},
	}
}

func summarize(input io.Reader, output io.Writer) error {
	const maxBytes = 16 << 20
	limited := &io.LimitedReader{R: input, N: maxBytes + 1}
	decoder := json.NewDecoder(limited)
	var reports []struct {
		Version    int             `json:"version"`
		Detector   string          `json:"detector"`
		Outcome    string          `json:"outcome"`
		DurationMS int64           `json:"durationMs"`
		ObservedAt time.Time       `json:"observedAt"`
		Target     contract.Target `json:"target"`
	}
	if err := decoder.Decode(&reports); err != nil {
		return fmt.Errorf("read a scan JSON array: %w", err)
	}
	var extra any
	if err := decoder.Decode(&extra); !errors.Is(err, io.EOF) || limited.N == 0 || len(reports) == 0 || len(reports) > 500 {
		return errors.New("expected one JSON scan of 1–500 observations under 16 MiB")
	}
	for _, report := range reports {
		if report.Version != contract.Version || report.Detector == "" || report.Target.Kind == "" ||
			(report.Outcome != "ok" && report.Outcome != "failed" && report.Outcome != "partial") || report.ObservedAt.IsZero() || report.DurationMS < 0 {
			return errors.New("scan contains an invalid report summary")
		}
	}
	for _, report := range reports {
		if _, err := fmt.Fprintf(output, "%s  %q  %q  %s  %dms\n", report.ObservedAt.Format(time.RFC3339),
			report.Detector, targetLabel(report.Target), report.Outcome, report.DurationMS); err != nil {
			return err
		}
	}
	return nil
}
