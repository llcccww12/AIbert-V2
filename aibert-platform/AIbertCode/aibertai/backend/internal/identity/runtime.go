package identity

import (
	"context"
	"errors"

	"aibertai.local/backend/internal/identity/sqlc"
	"github.com/jackc/pgx/v5"
)

var ErrRuntimeUnavailable = errors.New("该设备属于已下线的云电脑")

func (s *Service) runtimeAllowed(ctx context.Context, tx pgx.Tx, machine string) (bool, error) {
	if machine == "" {
		return true, nil
	}
	queries := sqlc.New(s.db)
	if tx != nil {
		queries = queries.WithTx(tx)
	}
	retired, err := queries.IsRetiredRuntime(ctx, &machine)
	return err == nil && !retired, err
}
