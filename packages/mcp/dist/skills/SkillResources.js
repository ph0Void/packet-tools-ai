"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.registerSkillsAsResources = registerSkillsAsResources;
const server_1 = require("@modelcontextprotocol/server");
const SkillLoader_1 = require("./SkillLoader.js");
const Logger_1 = require("../utils/Logger.js");
const SCHEME = "skill://";
function registerSkillsAsResources(server) {
    server.registerResource("skills", new server_1.ResourceTemplate(`${SCHEME}{slug}`, {
        list: async () => {
            const skills = await (0, SkillLoader_1.loadAllSkills)();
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
    }), {
        title: "User skills",
        description: "Instructions written by the user themselves (naming conventions, policies, procedures) that the model must follow.",
        mimeType: "text/markdown",
    }, async (uri, variables) => {
        const raw = variables.slug;
        const slug = (Array.isArray(raw) ? raw[0] ?? "" : raw ?? "").trim();
        const skills = await (0, SkillLoader_1.loadAllSkills)();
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
    });
    Logger_1.Logger.debug("Skills registered as MCP resources (skill://<slug>).");
}
//# sourceMappingURL=SkillResources.js.map