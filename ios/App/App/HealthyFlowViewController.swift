import Capacitor
#if WHISPER_TEST
import CapApp_SPM
#endif

final class HealthyFlowViewController: CAPBridgeViewController {
    override func capacitorDidLoad() {
        bridge?.registerPluginInstance(HealthyFlowWidgetPlugin())
        bridge?.registerPluginInstance(AppleSignInPlugin())
        bridge?.registerPluginInstance(GoogleSignInPlugin())
        bridge?.registerPluginInstance(DeviceCalendarPlugin())
        bridge?.registerPluginInstance(NativeSpeechPlugin())
        bridge?.registerPluginInstance(DeviceIdentityPlugin())
        bridge?.registerPluginInstance(TalkAttachmentsPlugin())
#if HANDSFREE_PROBE
        bridge?.registerPluginInstance(HandsFreeTalkProbePlugin())
#endif
#if WHISPER_TEST
        bridge?.registerPluginInstance(TestWhisperPlugin())
#endif
    }
}
