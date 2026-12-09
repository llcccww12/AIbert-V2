FROM node:22.23.3-bookworm-slim AS build
WORKDIR /src/aibert-platform/AIbertCode/aibertai/admin
RUN npm install -g pnpm@10.12.4
COPY aibert-platform/AIbertCode/aibertai/admin/package.json aibert-platform/AIbertCode/aibertai/admin/pnpm-lock.yaml aibert-platform/AIbertCode/aibertai/admin/pnpm-workspace.yaml ./
COPY aibert-platform/AIbertCode/aibertai/admin/patches ./patches
RUN pnpm install --frozen-lockfile
COPY aibert-platform/AIbertCode/aibertai/admin/ ./
COPY packages/maker-shared/src/branding.ts packages/maker-shared/src/pluginIconPresentation.ts packages/maker-shared/src/enterprisePluginCategory.ts packages/maker-shared/src/skillImportArchive.ts /src/packages/maker-shared/src/
COPY apps/desktop/resources/system-skills/aibert-doc/references/ /src/apps/desktop/resources/system-skills/aibert-doc/references/
RUN pnpm build

FROM node:22.23.3-bookworm-slim
WORKDIR /app
COPY --from=build /src/aibert-platform/AIbertCode/aibertai/admin/dist ./dist
COPY aibert-platform/AIbertCode/aibertai/admin/scripts/serve-admin.mjs ./scripts/
USER node
CMD ["node", "scripts/serve-admin.mjs"]
