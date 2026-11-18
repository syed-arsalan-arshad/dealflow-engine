import { Module } from "@nestjs/common";
import { OpportunitiesController } from "./opportunities.controller";
import { OpportunitiesService } from "./opportunities.service";
import { OpportunityRepository } from "./repositories/opportunity.repository";
import { StageRepository } from "../stages/repositories/stage.repository";
import { TransitionRepository } from "../transitions/repositories/transition.repository";
@Module({
  controllers: [OpportunitiesController],
  providers: [
    OpportunitiesService,
    OpportunityRepository,
    StageRepository,
    TransitionRepository,
  ],
})
export class OpportunitiesModule {}
