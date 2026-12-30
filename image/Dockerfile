# Job-Image: Jeder Factory-Job läuft in einem eigenen Container aus diesem Image.
# Enthält Claude Code, GitHub CLI, git, Node und einen Chromium für Screenshots/E2E-Tests.
FROM mcr.microsoft.com/playwright:v1.65.0-noble

ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update -qq \
 && apt-get install -y -qq --no-install-recommends git jq curl ca-certificates gnupg \
 && install -m 0755 -d /etc/apt/keyrings \
 && curl -fsSL https://cli.github.com/packages/githubcli-archive-keyring.gpg -o /etc/apt/keyrings/githubcli.gpg \
 && chmod go+r /etc/apt/keyrings/githubcli.gpg \
 && echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/githubcli.gpg] https://cli.github.com/packages stable main" > /etc/apt/sources.list.d/github-cli.list \
 && apt-get update -qq && apt-get install -y -qq gh \
 && rm -rf /var/lib/apt/lists/*

# gitleaks für die Schlüsselsuche in factory-verify, feste Version mit Prüfsumme
ARG GITLEAKS_VERSION=8.30.1
RUN case "$(dpkg --print-architecture)" in \
      amd64) arch=x64;   sum=551f6fc83ea457d62a0d98237cbad105af8d557003051f41f3e7ca7b3f2470eb ;; \
      arm64) arch=arm64; sum=e4a487ee7ccd7d3a7f7ec08657610aa3606637dab924210b3aee62570fb4b080 ;; \
      *) echo "gitleaks: Architektur nicht unterstützt" >&2; exit 1 ;; \
    esac \
 && curl -fsSL -o /tmp/gitleaks.tar.gz "https://github.com/gitleaks/gitleaks/releases/download/v${GITLEAKS_VERSION}/gitleaks_${GITLEAKS_VERSION}_linux_${arch}.tar.gz" \
 && echo "${sum}  /tmp/gitleaks.tar.gz" | sha256sum -c - \
 && tar -xzf /tmp/gitleaks.tar.gz -C /usr/local/bin gitleaks \
 && rm /tmp/gitleaks.tar.gz

# Playwright als globales Paket (Browser sind im Basis-Image schon vorhanden)
RUN npm install -g playwright@1.65.0 && npm cache clean --force
ENV NODE_PATH=/usr/lib/node_modules

# Factory-Werkzeuge, Playbook und Workflow
COPY image/bin/ /usr/local/bin/
COPY image/entrypoint.sh /factory/entrypoint.sh
COPY image/preview.sh /factory/preview.sh
COPY image/improve.sh /factory/improve.sh
COPY image/merge-check.sh /factory/merge-check.sh
COPY playbooks/factory.md /factory/playbook.md
COPY playbooks/inspect.md /factory/inspect.md
COPY playbooks/improve.md /factory/improve.md
COPY workflows/ /factory/workflows/
COPY image/pocock-build.sh /factory/pocock-build.sh
COPY image/hooks/ /factory/hooks/
RUN chmod +x /usr/local/bin/gh /usr/local/bin/factory-* /factory/*.sh /factory/hooks/*

# Matt Pococks Skills (github.com/mattpocock/skills, MIT), unverändert und auf festem Stand. Sie liegen beim
# Workflow pocock, der entrypoint stellt sie nur dort bereit. Installiert wird, was auch sein Plugin enthält.
# Aktualisieren: Commit ändern, factory-rollout.
ARG MATT_SKILLS_REF=d65391149dbb5fe76478e76fa8d5122b2aa5a70e
RUN git clone -q https://github.com/mattpocock/skills /tmp/mps \
 && git -C /tmp/mps checkout -q "$MATT_SKILLS_REF" \
 && mkdir -p /factory/workflows/pocock/skills \
 && jq -er '.skills[]' /tmp/mps/.claude-plugin/plugin.json > /tmp/mps-skills \
 && while read -r d; do cp -r "/tmp/mps/$d" /factory/workflows/pocock/skills/ || exit 1; done < /tmp/mps-skills \
 && cp /tmp/mps/LICENSE /factory/workflows/pocock/LICENSE-mattpocock-skills \
 && rm -rf /tmp/mps /tmp/mps-skills

# Claude Code als normaler Nutzer installieren (offizieller Installer)
USER pwuser
ENV HOME=/home/pwuser
RUN curl -fsSL https://claude.ai/install.sh | bash
# Python-Projekte: uv (verwaltet Python-Versionen und Pakete selbst)
RUN curl -LsSf https://astral.sh/uv/install.sh | sh
ENV PATH=/home/pwuser/.local/bin:$PATH

WORKDIR /work
ENTRYPOINT ["/factory/entrypoint.sh"]
