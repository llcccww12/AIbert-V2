package config

import (
	"errors"
	"fmt"
	"log/slog"
	"net"
	"net/url"
	"strconv"
	"strings"
	"time"

	"aibertai.local/backend/internal/envconfig"
)

const (
	defaultLogLevel      = slog.LevelWarn
	defaultHTTPAddress   = ":8080"
	defaultPprofAddress  = "127.0.0.1:6060"
	defaultShutdown      = 10 * time.Second
	defaultEndpointLimit = 1000
	defaultPublicURL     = "http://localhost:8080"
)

type HTTP struct {
	Addr            string
	PprofAddr       string
	ShutdownTimeout time.Duration
}

type Database struct {
	URL string
}

type Config struct {
	CloudBackendGateway string
	CloudImageRegistry  string
	ImageStateDir       string
	ImageImportDir      string
	RuntimeReleaseDir   string
	RuntimeVersion      string
	EngineReleaseDir    string
	EngineVersion       string
	DesktopReleaseDir   string
	HTTP
	Database
	Design
	RuntimeDesktopOrigins        []string
	RuntimeRelay                 bool
	RuntimeStateDir              string
	RuntimeServerID              string
	RuntimeVerificationKeysFile  string
	RuntimeSigningKeyFile        string
	RuntimePreviewOriginTemplate string
	RuntimeFilesOrigin           string
	PublicURL                    string
	EndpointMaxConnections       int
	InitialAdminName             string
	InitialAdminEmail            string
	InitialAdminPassword         string
	LogLevel                     slog.Level
}

func Load(args []string) (Config, error) {

	shutdownTimeout := defaultShutdown
	if value := envconfig.Getenv("AIBERTAI_SHUTDOWN_TIMEOUT"); value != "" {
		parsed, err := time.ParseDuration(value)
		if err != nil {
			return Config{}, fmt.Errorf("解析 AIBERTAI_SHUTDOWN_TIMEOUT: %w", err)
		}
		shutdownTimeout = parsed
	}

	logLevel := envOr("AIBERTAI_LOG_LEVEL", defaultLogLevel.String())

	endpointMax, err := strconv.Atoi(envOr("AIBERTAI_ENDPOINT_MAX_CONNECTIONS", strconv.Itoa(defaultEndpointLimit)))
	if err != nil {
		return Config{}, fmt.Errorf("解析端点连接上限: %w", err)
	}
	runtimeRelay, err := strconv.ParseBool(envOr("AIBERTAI_RUNTIME_RELAY", "true"))
	if err != nil {
		return Config{}, fmt.Errorf("解析远程执行开关: %w", err)
	}
	cfg := Config{
		CloudBackendGateway:          envconfig.Getenv("AIBERTAI_CLOUD_BACKEND_GATEWAY"),
		CloudImageRegistry:           envconfig.Getenv("AIBERTAI_CLOUD_IMAGE_REGISTRY"),
		ImageStateDir:                envconfig.Getenv("AIBERTAI_ENVIRONMENT_IMAGE_STATE_DIR"),
		ImageImportDir:               envconfig.Getenv("AIBERTAI_ENVIRONMENT_IMAGE_IMPORT_DIR"),
		RuntimeReleaseDir:            envconfig.Getenv("AIBERTAI_ENVIRONMENT_RUNTIME_DIR"),
		RuntimeVersion:               envconfig.Getenv("AIBERTAI_ENVIRONMENT_RUNTIME_VERSION"),
		EngineReleaseDir:             envconfig.Getenv("AIBERTAI_ENGINE_RELEASE_DIR"),
		EngineVersion:                envconfig.Getenv("AIBERTAI_ENGINE_VERSION"),
		DesktopReleaseDir:            strings.TrimSpace(envconfig.Getenv("AIBERTAI_DESKTOP_RELEASE_DIR")),
		Design:                       loadDesign(),
		RuntimeDesktopOrigins:        strings.FieldsFunc(envconfig.Getenv("AIBERTAI_RUNTIME_DESKTOP_ORIGINS"), func(r rune) bool { return r == ',' || r == ' ' }),
		RuntimeRelay:                 runtimeRelay,
		RuntimeStateDir:              envOr("AIBERTAI_RUNTIME_STATE_DIR", "data/runtime"),
		RuntimeServerID:              envconfig.Getenv("AIBERTAI_RUNTIME_SERVER_ID"),
		RuntimeVerificationKeysFile:  envconfig.Getenv("AIBERTAI_RUNTIME_VERIFICATION_KEYS_FILE"),
		RuntimeSigningKeyFile:        envconfig.Getenv("AIBERTAI_RUNTIME_SIGNING_KEY_FILE"),
		RuntimePreviewOriginTemplate: envconfig.Getenv("AIBERTAI_RUNTIME_PREVIEW_ORIGIN_TEMPLATE"),
		RuntimeFilesOrigin:           envconfig.Getenv("AIBERTAI_RUNTIME_FILES_ORIGIN"),
		Addr:                         envOr("AIBERTAI_HTTP_ADDR", defaultHTTPAddress),
		EndpointMaxConnections:       endpointMax,
		PprofAddr:                    envOr("AIBERTAI_PPROF_ADDR", defaultPprofAddress),
		ShutdownTimeout:              shutdownTimeout,
		URL:                          envconfig.Getenv("AIBERTAI_DATABASE_URL"),
		PublicURL:                    envOr("AIBERTAI_PUBLIC_URL", defaultPublicURL),
		InitialAdminName:             envOr("AIBERTAI_INITIAL_ADMIN_NAME", "AIbert 管理员"),
		InitialAdminEmail:            strings.TrimSpace(envconfig.Getenv("AIBERTAI_INITIAL_ADMIN_EMAIL")),
		InitialAdminPassword:         envconfig.Getenv("AIBERTAI_INITIAL_ADMIN_PASSWORD"),
	}

	if err := parseFlags(args, &cfg, &logLevel); err != nil {
		return Config{}, fmt.Errorf("解析启动参数: %w", err)
	}

	cfg.Addr = strings.TrimSpace(cfg.Addr)
	if cfg.Addr == "" {
		return Config{}, errors.New("HTTP 监听地址不能为空")
	}
	cfg.PprofAddr = strings.TrimSpace(cfg.PprofAddr)
	if cfg.PprofAddr == "" {
		return Config{}, errors.New("pprof 监听地址不能为空")
	}
	debugHost, _, err := net.SplitHostPort(cfg.PprofAddr)
	if err != nil || !net.ParseIP(debugHost).IsLoopback() {
		return Config{}, errors.New("pprof 必须监听回环 IP 地址")
	}
	cfg.URL = strings.TrimSpace(cfg.URL)
	if cfg.URL == "" {
		return Config{}, errors.New("AIBERTAI_DATABASE_URL 或 -database-url 不能为空")
	}
	cfg.PublicURL = strings.TrimRight(strings.TrimSpace(cfg.PublicURL), "/")
	if cfg.PublicURL == "" {
		return Config{}, errors.New("服务端公网地址不能为空")
	}
	parsed, err := url.Parse(cfg.PublicURL)
	if err != nil || (parsed.Scheme != "http" && parsed.Scheme != "https") || parsed.Host == "" || parsed.User != nil || parsed.RawQuery != "" || parsed.ForceQuery || parsed.Fragment != "" {
		if err != nil {
			slog.Warn("操作失败", "module", "config", "operation", "Load", "error", err)
		}
		return Config{}, errors.New("public-url 必须是无凭据、查询或片段的绝对 HTTP(S) 地址")
	}
	if (cfg.InitialAdminEmail == "") != (cfg.InitialAdminPassword == "") {
		return Config{}, errors.New("首次管理员邮箱和密码必须同时配置")
	}
	if cfg.InitialAdminPassword != "" && len(cfg.InitialAdminPassword) < 12 {
		return Config{}, errors.New("首次管理员密码不能少于 12 个字符")
	}
	cfg.RuntimeFilesOrigin = strings.TrimRight(strings.TrimSpace(cfg.RuntimeFilesOrigin), "/")
	if cfg.RuntimeFilesOrigin == "" {
		cfg.RuntimeFilesOrigin = cfg.PublicURL
	}
	if cfg.EndpointMaxConnections < 1 {
		return Config{}, errors.New("端点连接上限必须大于 0")
	}
	if cfg.ShutdownTimeout <= 0 {
		return Config{}, errors.New("优雅退出超时时间必须大于 0")
	}
	if err := cfg.LogLevel.UnmarshalText([]byte(logLevel)); err != nil {
		return Config{}, fmt.Errorf("解析日志级别: %w", err)
	}

	return cfg, nil
}

func envOr(key, fallback string) string {
	if value := envconfig.Getenv(key); value != "" {
		return value
	}
	return fallback
}
