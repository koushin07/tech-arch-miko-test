import type { AlertId, AlertMessage, ServiceId } from '../../src/domain/values/ids.js'
import type { TimerService } from '../../src/ports/driven.js'

export type ArmedTimer = {
  serviceId: ServiceId
  alertId: AlertId
  levelIndex: number
  message: AlertMessage
  delayMinutes: number
}

export class RecordingTimerService implements TimerService {
  readonly armed: ArmedTimer[] = []

  async startAcknowledgementTimer(
    serviceId: ServiceId,
    alertId: AlertId,
    levelIndex: number,
    message: AlertMessage,
    delayMinutes: number,
  ): Promise<void> {
    this.armed.push({ serviceId, alertId, levelIndex, message, delayMinutes })
  }
}
