import {
  BadRequestException,
  createParamDecorator,
  ExecutionContext,
} from "@nestjs/common";
import { isBigintId } from "./bigint-id";
type ScopedRequest = {
  header(name: string): string | undefined;
  params: Record<string, string | undefined>;
};

export const WorkspaceId = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): string => {
    const request = ctx.switchToHttp().getRequest<ScopedRequest>();
    const header = request.header("X-Workspace-Id");
    const path = request.params.workspaceId;
    if (
      !header ||
      !isBigintId(header) ||
      typeof path !== "string" ||
      !isBigintId(path) ||
      header !== path
    ) {
      throw new BadRequestException(
        "X-Workspace-Id must be a positive BIGINT ID matching the workspace in the URL",
      );
    }
    return path;
  },
);
