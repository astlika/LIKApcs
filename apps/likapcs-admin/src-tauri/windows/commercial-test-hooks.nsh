; Experimental installer only. This file is not used by the legacy release.
!include nsDialogs.nsh
!include LogicLib.nsh
!define COMMERCIAL_HOOK_DIR "${__FILEDIR__}"

; Hooks are included before Tauri declares its pages: this page appears first.
Page custom CommercialSetupPage

Function CommercialSetupPage
  InitPluginsDir
  File /oname=$PLUGINSDIR\likapcs-commercial-setup.ps1 "${COMMERCIAL_HOOK_DIR}\commercial-test-setup.ps1"
  File /oname=$PLUGINSDIR\likapcs-activation-node.exe "${COMMERCIAL_HOOK_DIR}\..\runtime\likapcs-server.exe"
  File /oname=$PLUGINSDIR\commercial-activation.cjs "${COMMERCIAL_HOOK_DIR}\activation-cli.cjs"
  IfFileExists "$EXEDIR\likaapps-bootstrap.json" commercial_bootstrap_found
  MessageBox MB_ICONSTOP "Place likaapps-bootstrap.json in the same folder as this installer, then run it again."
  Quit
commercial_bootstrap_found:
  ClearErrors
  CopyFiles /SILENT "$EXEDIR\likaapps-bootstrap.json" "$PLUGINSDIR\likaapps-bootstrap.json"
  IfErrors 0 commercial_bootstrap_copied
  MessageBox MB_ICONSTOP "Could not read the bootstrap configuration."
  Quit
commercial_bootstrap_copied:
  ; nsExec hides child process windows on some Windows setups, so use ExecWait for this GUI.
  ClearErrors
  ExecWait 'powershell.exe -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$PLUGINSDIR\likapcs-commercial-setup.ps1" -PluginDir "$PLUGINSDIR"' $0
  ${If} ${Errors}
    MessageBox MB_ICONSTOP "Could not start the setup window."
    Quit
  ${EndIf}
  ${If} $0 != 0
    MessageBox MB_ICONEXCLAMATION "Commercial setup was cancelled or failed. Installation will stop."
    Quit
  ${EndIf}
  ; The external dialog is complete: skip the otherwise empty NSIS custom page.
  Abort
FunctionEnd

!macro NSIS_HOOK_POSTINSTALL
  ; Marks this install only. The server reads the user-scoped protected configuration on start.
  CreateDirectory "$INSTDIR\runtime\server"
  FileOpen $0 "$INSTDIR\runtime\server\commercial-test-enabled" w
  IfErrors commercial_marker_failed
  FileWrite $0 "experimental-test-only"
  FileClose $0
  Goto commercial_marker_done
commercial_marker_failed:
  MessageBox MB_ICONSTOP "Could not enable the experimental configuration. Do not use this installation."
  SetErrorLevel 1
  Quit
commercial_marker_done:
!macroend
