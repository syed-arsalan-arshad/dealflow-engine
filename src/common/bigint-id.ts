import { BadRequestException, Injectable, PipeTransform } from "@nestjs/common";
import { registerDecorator, ValidationOptions } from "class-validator";

const MAX_ID = 9223372036854775807n;
export function isBigintId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^[1-9][0-9]{0,18}$/.test(value) &&
    BigInt(value) <= MAX_ID
  );
}
export function IsBigintId(options?: ValidationOptions): PropertyDecorator {
  return (target, propertyName) =>
    registerDecorator({
      name: "isBigintId",
      target: target.constructor,
      propertyName: String(propertyName),
      options,
      validator: {
        validate: isBigintId,
        defaultMessage: () =>
          "must be a positive PostgreSQL BIGINT ID encoded as a decimal string",
      },
    });
}
@Injectable()
export class BigintIdPipe implements PipeTransform<unknown, string> {
  transform(value: unknown): string {
    if (!isBigintId(value))
      throw new BadRequestException(
        "ID must be a positive PostgreSQL BIGINT encoded as a decimal string",
      );
    return value;
  }
}
