package app

import (
	"aibertai.local/backend/internal/groupmaterial"
	"aibertai.local/backend/internal/identity"
	"aibertai.local/backend/internal/projectchat"
	"aibertai.local/backend/internal/resource"
	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

func registerProjectChat(router chi.Router, pool *pgxpool.Pool, identities *identity.Service, storage resource.Storage) {
	router.Route("/api/v1/project-chat/v1", func(chat chi.Router) {
		projectchat.Register(chat, pool, identities.RequireAgent, identities.ValidCredential, storage)
		groupmaterial.NewService(pool).WithWorkspaceStorage(storage).RegisterAgent(chat.With(identities.RequireAgent))
	})
}
