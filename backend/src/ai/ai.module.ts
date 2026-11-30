import { Module } from '@nestjs/common';
import { CallsModule } from '../calls/calls.module';
import { AiController } from './ai.controller';
import { AiProvider, SpeechRecognizer, SpeechSynthesizer } from './ai.ports';
import { AiSettingsService } from './ai-settings.service';
import { KnowledgeService } from './knowledge.service';
import { KokoroSynthesizer } from './kokoro.synthesizer';
import { LeiaService } from './leia.service';
import { OllamaProvider } from './ollama.provider';
import { WhisperRecognizer } from './whisper.recognizer';

@Module({
  imports: [CallsModule],
  controllers: [AiController],
  providers: [
    AiSettingsService,
    KnowledgeService,
    LeiaService,
    // Ollama y Kokoro son la implementación de hoy: se cambian aquí sin tocar a Leia.
    { provide: AiProvider, useClass: OllamaProvider },
    { provide: SpeechSynthesizer, useClass: KokoroSynthesizer },
    { provide: SpeechRecognizer, useClass: WhisperRecognizer },
  ],
  exports: [LeiaService],
})
export class AiModule {}
