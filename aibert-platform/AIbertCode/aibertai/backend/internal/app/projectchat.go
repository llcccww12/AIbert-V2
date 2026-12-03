package app

import (
	"aibertai.local/backend/internal/groupmaterial"
	"aibertai.local/backend/internal/identity"
	"aibertai.local/backend/internal/projectchat"
	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

func registerProjectChat(router chi.Router, pool *pgxpool.Pool, identities *identity.Service) {
	router.Route("/api/v1/project-chat/v1", func(chat chi.Router) {
		projectchat.Register(chat, pool, identities.RequireAgent, identities.ValidCredential)
		groupmaterial.NewService(pool).RegisterAgent(chat.With(identities.RequireAgent))
	})
}
