package main

import (
	"context"
	"encoding/json"
	"errors"
	"time"

	"github.com/spf13/cobra"

	"github.com/adityaapraveen/aftermath/engine/internal/scanner"
)

func cronConflictsCommand(format, failOn *string, timeout *time.Duration) *cobra.Command {
	var path string
	var windowDays int
	command := &cobra.Command{
		Use: "conflicts", Short: "Simulate overlapping jobs in named resource groups", Args: cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			if path == "" || (*format != "text" && *format != "json") || *timeout <= 0 || *timeout > time.Minute || (*failOn != "" && severityOrdinal(*failOn) == 0) {
				return errors.New("provide a group configuration, valid format, and scan timeout")
			}
			var config struct {
				Groups []scanner.CronGroup `json:"groups"`
			}
			if err := readScanConfig(path, &config); err != nil {
				return err
			}
			ctx, cancel := context.WithTimeout(cmd.Context(), *timeout)
			defer cancel()
			conflicts, err := scanner.CronConflicts(ctx, config.Groups, time.Now().UTC(), windowDays)
			if err != nil {
				return err
			}
			if *format == "json" {
				if err := json.NewEncoder(cmd.OutOrStdout()).Encode(conflicts); err != nil {
					return err
				}
			} else if len(conflicts) == 0 {
				cmd.Println("No overlapping jobs in the configured groups.")
			} else {
				for _, conflict := range conflicts {
					cmd.Printf("%s: %s and %s may overlap from %s to %s\n", conflict.Group, conflict.FirstJob, conflict.OtherJob,
						conflict.StartAt.Format(time.RFC3339), conflict.EndAt.Format(time.RFC3339))
				}
			}
			if len(conflicts) > 0 && *failOn != "" && severityOrdinal(*failOn) <= severityOrdinal("medium") {
				return violations{}
			}
			return nil
		},
	}
	command.Flags().StringVar(&path, "config", "", "JSON resource group configuration")
	command.Flags().IntVar(&windowDays, "window", 30, "number of days to simulate, up to 90")
	return command
}
