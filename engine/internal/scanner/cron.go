package scanner

import (
	"context"
	"errors"
	"regexp"
	"slices"
	"strings"
	"time"
	_ "time/tzdata"

	"github.com/robfig/cron/v3"

	"github.com/adityaapraveen/aftermath/engine/internal/contract"
)

var zoneName = regexp.MustCompile(`^[A-Za-z0-9_+/-]{1,64}$`)

func scanCron(ctx context.Context, target contract.Target, now time.Time) (contract.Cron, error) {
	result := contract.Cron{Kind: "cron", HorizonDays: 90, Next: []time.Time{}, Gaps: []time.Time{}, Repeats: []time.Time{}}
	if len(target.Expression) > 120 || len(strings.Fields(target.Expression)) != 5 || !zoneName.MatchString(target.Timezone) || target.Timezone == "Local" ||
		target.DurationMinutes == nil || *target.DurationMinutes < 0 || *target.DurationMinutes > 1440 || target.AllowOverlap == nil {
		return result, errors.New("expected a five-field cron expression, IANA timezone and bounded duration")
	}
	zone, err := time.LoadLocation(target.Timezone)
	if err != nil {
		return result, errors.New("unknown IANA timezone")
	}
	schedule, err := cron.ParseStandard(target.Expression)
	if err != nil {
		return result, errors.New("invalid cron expression")
	}
	end := now.AddDate(0, 0, 90)
	startWall := wallTime(now.In(zone)).Add(-24 * time.Hour)
	endWall := wallTime(end.In(zone)).Add(24 * time.Hour)
	var executions []time.Time
	lastDay := -1
	var offsets []int
	for candidate := schedule.Next(startWall); !candidate.IsZero() && !candidate.After(endWall); candidate = schedule.Next(candidate) {
		if err := ctx.Err(); err != nil {
			return result, err
		}
		if candidate.YearDay() != lastDay {
			lastDay = candidate.YearDay()
			offsets = dayOffsets(candidate, zone)
		}
		var physical []time.Time
		for _, offset := range offsets {
			actual := candidate.Add(-time.Duration(offset) * time.Second)
			if wallTime(actual.In(zone)).Equal(candidate) {
				physical = append(physical, actual)
			}
		}
		slices.SortFunc(physical, func(a, b time.Time) int { return a.Compare(b) })
		if len(physical) == 0 {
			guess := time.Date(candidate.Year(), candidate.Month(), candidate.Day(), candidate.Hour(), candidate.Minute(), 0, 0, zone).UTC()
			if !guess.Before(now) && guess.Before(end) && len(result.Gaps) < 8 {
				result.Gaps = append(result.Gaps, guess)
			}
		}
		if len(physical) > 1 && !physical[1].Before(now) && physical[1].Before(end) && len(result.Repeats) < 8 {
			result.Repeats = append(result.Repeats, physical[1])
		}
		for _, run := range physical {
			if !run.Before(now) && run.Before(end) {
				executions = append(executions, run)
			}
		}
	}
	slices.SortFunc(executions, func(a, b time.Time) int { return a.Compare(b) })
	result.Next = append(result.Next, executions[:min(len(executions), 8)]...)
	for i := 1; i < len(executions); i++ {
		gap := executions[i].Sub(executions[i-1]).Minutes()
		if result.TightestGapMinutes == nil || gap < *result.TightestGapMinutes {
			result.TightestGapMinutes = &gap
		}
		if result.OverlapAt == nil && !*target.AllowOverlap && float64(*target.DurationMinutes) > gap {
			at := executions[i]
			result.OverlapAt = &at
		}
	}
	return result, nil
}

func wallTime(local time.Time) time.Time {
	return time.Date(local.Year(), local.Month(), local.Day(), local.Hour(), local.Minute(), local.Second(), local.Nanosecond(), time.UTC)
}

func dayOffsets(wall time.Time, zone *time.Location) []int {
	var offsets []int
	day := time.Date(wall.Year(), wall.Month(), wall.Day(), 0, 0, 0, 0, time.UTC)
	for hours := -36; hours <= 60; hours += 6 {
		_, offset := day.Add(time.Duration(hours) * time.Hour).In(zone).Zone()
		if !slices.Contains(offsets, offset) {
			offsets = append(offsets, offset)
		}
	}
	return offsets
}
