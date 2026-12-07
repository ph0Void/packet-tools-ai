import { ResourceTemplate } from "@modelcontextprotocol/server";
import type { McpServer } from "@modelcontextprotocol/server";
import { loadAllSkills } from "./SkillLoader";
import { Logger } from "@/utils/Logger";

const SCHEME = "skill://";

export function registerSkillsAsResources(server: McpServer): void {
  server.registerResource(
    "skills",
    new ResourceTemplate(`${SCHEME}{slug}`, {
      list: async () => {
        const skills = await loadAllSkills();
        return {
          resources: skills.map((skill) => ({
            uri: `${SCHEME}${skill.slug}`,
            name: skill.slug,
            title: skill.title,
            description: skill.description ?? undefined,
            mimeType: "text/markdown",
          })),
        };
      },
    }),
    {
      title: "User skills",
      description:
        "Instructions written by the user themselves (naming conventions, policies, procedures) that the model must follow.",
      mimeType: "text/markdown",
    },
    async (uri, variables) => {
      const raw = variables.slug;
      const slug = (Array.isArray(raw) ? raw[0] ?? "" : raw ?? "").trim();
      const skills = await loadAllSkills();
      const skill = skills.find((candidate) => candidate.slug === slug);

      if (!skill) {
        const availableSlugs = skills.map((candidate) => candidate.slug).join(", ") || "(none)";
        return {
          contents: [
            {
              uri: uri.toString(),
              mimeType: "text/plain",
              text: `No skill exists with the slug '${slug}'. Available skills: ${availableSlugs}.`,
            },
          ],
        };
      }

      return {
        contents: [
          {
            uri: uri.toString(),
            mimeType: "text/markdown",
            text: `# ${skill.title}\n\n${skill.content}`,
          },
        ],
      };
    },
  );

  Logger.debug("Skills registered as MCP resources (skill://<slug>).");
}
