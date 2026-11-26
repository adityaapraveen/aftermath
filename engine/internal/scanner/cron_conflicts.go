package scanner

import (
	"context"
	"errors"
	"fmt"
	"regexp"
	"time"

	"github.com/adityaapraveen/aftermath/engine/internal/contract"
)

type CronGroup struct {
	Name string    `json:"name"`
	Jobs []CronJob `json:"jobs"`
}

type CronJob struct {
	Name            string `json:"name"`
	Expression      string `json:"expression"`
	Timezone        string `json:"timezone"`
	DurationMinutes int    `json:"durationMinutes"`
}

type CronConflict struct {
	Group    string    `json:"group"`
	FirstJob string    `json:"firstJob"`
	OtherJob string    `json:"otherJob"`
	StartAt  time.Time `json:"startAt"`
	EndAt    time.Time `json:"endAt"`
}

var groupLabel = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_. -]{0,79}$`)

func CronConflicts(ctx context.Context, groups []CronGroup, now time.Time, windowDays int) ([]CronConflict, error) {
	if len(groups) < 1 || len(groups) > 8 || windowDays < 1 || windowDays > 90 {
		return nil, errors.New("provide 1–8 resource groups and a window of 1–90 days")
	}
	output := []CronConflict{}
	groupNames := map[string]bool{}
	for _, group := range groups {
		if !groupLabel.MatchString(group.Name) || groupNames[group.Name] || len(group.Jobs) < 2 || len(group.Jobs) > 6 {
			return nil, errors.New("each resource group needs a unique name and 2–6 jobs")
		}
		groupNames[group.Name] = true
		jobNames := map[string]bool{}
		executions := make([][]time.Time, len(group.Jobs))
		for i, job := range group.Jobs {
			if !groupLabel.MatchString(job.Name) || jobNames[job.Name] || job.DurationMinutes <= 0 || job.DurationMinutes > 1440 {
				return nil, errors.New("each job needs a unique name and a positive expected duration")
			}
			jobNames[job.Name] = true
			allowOverlap := true
			_, starts, err := simulateCron(ctx, contract.Target{
				Expression: job.Expression, Timezone: job.Timezone, DurationMinutes: &job.DurationMinutes,
				AllowOverlap: &allowOverlap, WindowDays: windowDays,
			}, now)
			if err != nil {
				return nil, fmt.Errorf("%s / %s: %w", group.Name, job.Name, err)
			}
			executions[i] = starts
		}
		for i, first := range group.Jobs {
			for j := i + 1; j < len(group.Jobs); j++ {
				if err := ctx.Err(); err != nil {
					return nil, err
				}
				other := group.Jobs[j]
				start, end := firstCronOverlap(executions[i], executions[j], time.Duration(first.DurationMinutes)*time.Minute, time.Duration(other.DurationMinutes)*time.Minute)
				if !start.IsZero() {
					output = append(output, CronConflict{Group: group.Name, FirstJob: first.Name, OtherJob: other.Name, StartAt: start, EndAt: end})
				}
			}
		}
	}
	return output, nil
}

func firstCronOverlap(first, other []time.Time, firstDuration, otherDuration time.Duration) (time.Time, time.Time) {
	for i, j := 0, 0; i < len(first) && j < len(other); {
		firstEnd, otherEnd := first[i].Add(firstDuration), other[j].Add(otherDuration)
		if first[i].Before(otherEnd) && other[j].Before(firstEnd) {
			start, end := first[i], firstEnd
			if other[j].After(start) {
				start = other[j]
			}
			if otherEnd.Before(end) {
				end = otherEnd
			}
			return start, end
		}
		if firstEnd.Before(otherEnd) {
			i++
		} else {
			j++
		}
	}
	return time.Time{}, time.Time{}
}
