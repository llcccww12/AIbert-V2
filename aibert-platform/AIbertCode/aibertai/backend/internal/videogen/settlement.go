package videogen

import (
	"context"
	"errors"

	"aibertai.local/backend/internal/billing"
	"aibertai.local/backend/internal/proxy"
	"aibertai.local/backend/internal/videogen/sqlc"
	"github.com/jackc/pgx/v5"
)

const gatewayContainerTailMs = 250

func gatewayBillingDuration(archived, reserved int64) int64 {
	if reserved > 0 && reserved <= billing.MaxVideoDurationMs && archived > reserved && archived-reserved <= gatewayContainerTailMs {
		return reserved
	}
	return archived
}

func (s *Service) recoverGatewayOutput(ctx context.Context, id, userID, transactionID string, price pricingSnapshot) error {
	queries := sqlc.New(s.pool)
	row, err := queries.RecoverableGatewayOutput(ctx, sqlc.RecoverableGatewayOutputParams{
		ID: id, UserID: userID, Reserve: price.ReservedCredits, ReservedDuration: price.MaxDurationMs,
	})
	if errors.Is(err, pgx.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	if !seedanceVideoGateway(proxy.Target{UpstreamModel: row.ModelID, BaseURL: row.BaseUrl}) {
		return nil
	}
	usage := billing.Usage{Result: "succeeded", Known: true, VideoDurationMs: price.MaxDurationMs}
	if err := s.billing.Finish(ctx, transactionID, usage); err != nil {
		return err
	}
	if err := s.billing.Settle(ctx, transactionID); err != nil {
		return err
	}
	if _, err := s.billing.VideoCharge(ctx, transactionID, userID); err != nil {
		if pending, ok := errors.AsType[*billing.VideoChargeError](err); ok && (pending.Status == "settling" || pending.Status == "unknown") {
			return nil
		}
		return err
	}
	return queries.MarkRecoveredVideoJobSucceeded(ctx, sqlc.MarkRecoveredVideoJobSucceededParams{ID: id, OutputDurationMs: &price.MaxDurationMs})
}
