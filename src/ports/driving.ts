import type {
  ReceiveAcknowledgementCommand,
  ReceiveAcknowledgementTimeoutCommand,
  ReceiveAlertCommand,
  ReceiveHealthyEventCommand,
} from '../domain/commands.js'

/** (3) on the diagram — driven by the Alerting Adapter. */
export interface AlertReceiver {
  receiveAlert(command: ReceiveAlertCommand): Promise<void>
}

/** (8) on the diagram — driven by the Console Adapter. */
export interface AcknowledgementReceiver {
  receiveAcknowledgement(command: ReceiveAcknowledgementCommand): Promise<void>
}

/** (9) on the diagram — driven by the Timer Adapter. */
export interface AcknowledgementTimeoutReceiver {
  receiveAcknowledgementTimeout(command: ReceiveAcknowledgementTimeoutCommand): Promise<void>
}

/** (2) on the diagram — driven by the Console Adapter. */
export interface HealthyEventReceiver {
  receiveHealthyEvent(command: ReceiveHealthyEventCommand): Promise<void>
}
