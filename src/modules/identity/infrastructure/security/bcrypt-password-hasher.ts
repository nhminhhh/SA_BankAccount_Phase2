import { Inject, Injectable } from "@nestjs/common";
import { ConfigType } from "@nestjs/config";
import * as bcrypt from "bcrypt";
import appConfig from "@src/common/config/app.config";
import { PasswordHasherPort } from "../../application/ports/password-hasher.port";

@Injectable()
export class BcryptPasswordHasher implements PasswordHasherPort {
  private readonly dummyHash: string;

  constructor(
    @Inject(appConfig.KEY)
    private readonly config: ConfigType<typeof appConfig>,
  ) {
    // Generate once at startup with the exact configured cost so timing
    // for non-existent emails matches real users regardless of BCRYPT_ROUNDS.
    this.dummyHash = bcrypt.hashSync("dummy-timing-guard", this.config.bcryptRounds);
  }

  async hash(plainPassword: string): Promise<string> {
    return bcrypt.hash(plainPassword, this.config.bcryptRounds);
  }

  async compare(plainPassword: string, passwordHash: string): Promise<boolean> {
    return bcrypt.compare(plainPassword, passwordHash);
  }

  getDummyHash(): string {
    return this.dummyHash;
  }
}
