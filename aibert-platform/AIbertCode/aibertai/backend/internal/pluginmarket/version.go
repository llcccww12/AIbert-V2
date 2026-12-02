package pluginmarket

import (
	"cmp"
	"regexp"
	"strings"
)

var semanticVersion = regexp.MustCompile(`^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$`)
var numericIdentifier = regexp.MustCompile(`^[0-9]+$`)

func parseVersion(version string) []string {
	if len(version) > 32 {
		return nil
	}
	parts := semanticVersion.FindStringSubmatch(version)
	if parts != nil {
		for _, item := range strings.Split(parts[4], ".") {
			if len(item) > 1 && item[0] == '0' && numericIdentifier.MatchString(item) {
				return nil
			}
		}
	}
	return parts
}

func numericCompare(a, b string) int {
	if difference := cmp.Compare(len(a), len(b)); difference != 0 {
		return difference
	}
	return strings.Compare(a, b)
}

func compareVersions(left, right string) (int, bool) {
	a, b := parseVersion(left), parseVersion(right)
	if a == nil || b == nil {
		return 0, false
	}
	for index := 1; index <= 3; index++ {
		if difference := numericCompare(a[index], b[index]); difference != 0 {
			return difference, true
		}
	}
	if a[4] == "" || b[4] == "" {
		return strings.Compare(b[4], a[4]), true
	}
	preA, preB := strings.Split(a[4], "."), strings.Split(b[4], ".")
	for index := 0; index < min(len(preA), len(preB)); index++ {
		left, right := preA[index], preB[index]
		leftNum, rightNum := numericIdentifier.MatchString(left), numericIdentifier.MatchString(right)
		switch {
		case leftNum && rightNum:
			if difference := numericCompare(left, right); difference != 0 {
				return difference, true
			}
		case leftNum:
			return -1, true
		case rightNum:
			return 1, true
		default:
			if difference := strings.Compare(left, right); difference != 0 {
				return difference, true
			}
		}
	}
	return cmp.Compare(len(preA), len(preB)), true
}
