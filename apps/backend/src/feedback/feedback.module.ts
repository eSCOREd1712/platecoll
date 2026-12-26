import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { FeedbackMessageEntity } from './entities/feedback-message.entity';

@Module({
  imports: [TypeOrmModule.forFeature([FeedbackMessageEntity])],
  exports: [TypeOrmModule],
})
export class FeedbackModule {}