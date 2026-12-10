// Package envconfig reads AIbertAI deployment settings.
package envconfig

import "os"

func LookupEnv(key string) (string, bool) {
	return os.LookupEnv(key)
}

func Getenv(key string) string {
	value, _ := LookupEnv(key)
	return value
}
