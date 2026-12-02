import type {
  Attachment,
  ModelProfile,
  ModelSelection,
  StartRunInput,
} from "./domain";
import type { RunAttachmentPort } from "./run-attachment-port";
import type { ModelProfileService } from "./model-profile-service";
import { HostError } from "./host-error";
import { harnessEfforts } from "@yomni/model-catalog";

type ResolvedProfile = Awaited<ReturnType<ModelProfileService["resolve"]>>;
const directImageTypes = new Set(["image/png", "image/jpeg"]);
const cliFileTypes = new Set([
  "application/pdf",
  "text/plain",
  "text/markdown",
  "application/json",
]);

/** Native CLI options are opaque IDs; API reasoning follows the model catalog. */
export function validateSelectionReasoning(
  profile: ModelProfile,
  selection: ModelSelection,
): void {
  if (profile.connection?.kind === "agent") {
    if (
      selection.cliReasoning === undefined ||
      selection.cliReasoning === "" ||
      profile.modelConfigurations?.[selection.model]?.cliReasoningOptions?.some(
        (option) => option.id === selection.cliReasoning,
      )
    )
      return;
  } else if (
    harnessEfforts(profile, selection.model, selection.harness).includes(selection.reasoningEffort)
  )
    return;
  throw new HostError(
    "MODEL_UNAVAILABLE",
    "run-input",
    "所选推理级别未对该模型启用",
    false,
  );
}

/** Resolved inputs for one run; conversation and execution state stay with RunService. */
export interface PreparedRunInput {
  readonly profile: ResolvedProfile;
  readonly attachments: readonly Attachment[];
}

/** Owns input resolution and model/attachment compatibility, not execution. */
export class RunInputService {
  constructor(
    private readonly models: ModelProfileService,
    private readonly attachments:
      | Pick<RunAttachmentPort, "resolve">
      | undefined,
  ) {}

  async prepare(input: StartRunInput): Promise<PreparedRunInput> {
    const attachments = await this.resolveAttachments(input.attachmentIds);
    const profile = input.selection.harness
      ? await this.models.resolveSelection(input.selection)
      : await this.models.resolve(input.selection.profileId);
    this.models.authorizeExecution?.(profile, input.selection.harness);
    if (profile.purpose === "embedding")
      throw new HostError(
        "MODEL_UNAVAILABLE",
        "run-input",
        "向量模型不能用于对话，请选择对话模型",
        false,
      );
    if (!profile.models.includes(input.selection.model))
      throw new HostError(
        "MODEL_UNAVAILABLE",
        "run-input",
        "所选模型未启用",
        false,
      );
    if (!profile.enabled)
      throw new HostError(
        "MODEL_UNAVAILABLE",
        "run-input",
        "该 API 配置已禁用，请选择已启用的配置",
        false,
      );
    validateSelectionReasoning(profile, input.selection);
    await this.checkAttachments(profile, input.selection.model, attachments);
    return { profile, attachments };
  }

  async prepareQueued(
    profileId: string,
    model: string,
    ids?: readonly string[],
  ): Promise<readonly Attachment[]> {
    const attachments = await this.resolveAttachments(ids);
    if (!attachments.length) return attachments;
    const profile = await this.models.resolve(profileId);
    await this.checkAttachments(profile, model, attachments);
    return attachments;
  }

  private async resolveAttachments(
    ids?: readonly string[],
  ): Promise<readonly Attachment[]> {
    if (!ids?.length) return [];
    if (!this.attachments)
      throw new HostError(
        "ATTACHMENT_UNAVAILABLE",
        "run-input",
        "Attachments unavailable",
        true,
      );
    return this.attachments.resolve(ids);
  }

  private async checkAttachments(
    profile: ResolvedProfile,
    model: string,
    attachments: readonly Attachment[],
  ): Promise<void> {
    if (profile.connection?.kind === "agent") {
      const config = profile.modelConfigurations?.[model];
      const unsupported = attachments.some((file) =>
        directImageTypes.has(file.mimeType)
          ? !config?.cliImages
          : !config?.cliFiles || !cliFileTypes.has(file.mimeType),
      );
      if (unsupported)
        throw new HostError(
          "UNSUPPORTED_ATTACHMENT",
          "run-input",
          "当前 CLI 不支持该附件格式",
          false,
        );
      return;
    }
    const images = attachments.filter((file) =>
      file.mimeType.startsWith("image/"),
    );
    if (!images.length) return;
    if (images.some((file) => !directImageTypes.has(file.mimeType)))
      throw new HostError(
        "UNSUPPORTED_ATTACHMENT",
        "run-input",
        "仅支持直接发送 PNG/JPEG 图片；请转换图片格式后重试",
        false,
      );
    if (!(await this.models.supportsImages(profile, model)))
      throw new HostError(
        "VISION_UNAVAILABLE",
        "run-input",
        "当前模型未开启视觉输入；请在模型设置中确认支持视觉，或选择支持图片的模型",
        false,
      );
  }
}
