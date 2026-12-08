import { Module } from '@nestjs/common';
import { MeetingsController, MyMeetingController } from './meetings.controller.js';
import { MeetingsService } from './meetings.service.js';

@Module({ controllers: [MeetingsController, MyMeetingController], providers: [MeetingsService] })
export class MeetingsModule {}
