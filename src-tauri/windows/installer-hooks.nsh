; Windows Firewall silently blocks inbound connections for an app whose first-run prompt was
; dismissed, which breaks pairing (discovery still works, so it only shows up as a connect
; timeout). The installer opens the app explicitly instead of relying on that prompt.
; Rules are created per executable, so every Link port is covered without listing them.
;
; The virtual webcam is registered here so phones can be used as a camera without a UAC prompt on
; first use. Windows 11 (build 22000 and newer) gets Link's Media Foundation camera, which Store apps
; such as WhatsApp can see and which browsers and other apps can see too; the older DirectShow camera
; (Softcam) is removed there, or apps would list two cameras with the same name. Earlier Windows gets
; Softcam. regsvr32 must be the 64-bit one, which a 32-bit installer only reaches through Sysnative.
;
; WinFsp provides the kernel side of mounted phone drives, and ViGEmBus the virtual game
; controllers for the joystick tool. Each bundled installer is run silently when its driver is not
; already present.
;
; The virtual display for Second Screen is Virtual Display Driver (MIT, signed by SignPath Foundation, so
; Windows trusts it without any certificate step). Its package is staged here, and this executable is
; registered as the LinkDisplayHelper service, which adds the virtual monitor while a phone uses it and
; removes it afterwards without a prompt (see core/display_helper.rs). Nothing appears until then.

; The installer offers "anyone" (needs admin) or "just me" (no admin). Drivers, the display service,
; the virtual camera and the firewall rule all need admin, so a "just me" install skips them and Link
; runs without the drive, joystick, Second Screen and webcam features (installing again for anyone adds
; them). This page text says so before the user picks.
!define LINK_MODE_TEXT "Installing for anyone is recommended: it needs administrator access and gives every feature (phone drive, game controller, Second Screen, phone webcam). Installing just for you needs no administrator access, but those four features will not work."
!define LINK_MODE_ALLUSERS "Install for anyone using this computer (recommended, needs administrator)"
!define LINK_MODE_CURRENTUSER "Install just for me (no administrator, fewer features)"
!define MULTIUSER_INSTALLMODEPAGE_TEXT_TOP "${LINK_MODE_TEXT}"
!define MULTIUSER_INSTALLMODEPAGE_TEXT_ALLUSERS "${LINK_MODE_ALLUSERS}"
!define MULTIUSER_INSTALLMODEPAGE_TEXT_CURRENTUSER "${LINK_MODE_CURRENTUSER}"

; Tauri's template starts a mixed-mode installer at the "highest" level, so an administrator account gets a
; UAC prompt before it can even choose "just me". Link's installer starts as the user instead (see
; the "Link:" line in installer.nsi, Link's copy of the template). Not elevated, the template's own
; choice page hides itself, so this page asks instead: "just me" carries on as the user, "for anyone"
; starts the installer again elevated (one UAC prompt) and this copy quits. An installer that already
; runs elevated skips this page and shows the template's page, unless it was restarted from here.
!include nsDialogs.nsh
!include LogicLib.nsh

Var LinkModeAllUsers

!macro LINK_IS_ADMIN RESULT
  UserInfo::GetAccountType
  Pop ${RESULT}
!macroend

Function LinkModePagePre
  !insertmacro LINK_IS_ADMIN $0
  ${GetParameters} $1
  ClearErrors
  ${GetOptions} $1 "/P" $2
  ${IfNot} ${Errors}
    Abort ; passive install: no pages
  ${EndIf}
  ${If} $0 == "Admin"
    Abort
  ${EndIf}
  !insertmacro MUI_HEADER_TEXT "How to install Link" "Choose who Link is installed for."
  nsDialogs::Create 1018
  Pop $0
  ${NSD_CreateLabel} 0 0 100% 48u "${LINK_MODE_TEXT}"
  Pop $0
  ${NSD_CreateRadioButton} 10u 56u -10u 12u "${LINK_MODE_ALLUSERS}"
  Pop $LinkModeAllUsers
  ${NSD_CreateRadioButton} 10u 74u -10u 12u "${LINK_MODE_CURRENTUSER}"
  Pop $0
  ${NSD_Check} $LinkModeAllUsers
  nsDialogs::Show
FunctionEnd

Function LinkModePageLeave
  ${NSD_GetState} $LinkModeAllUsers $0
  ${If} $0 == ${BST_CHECKED}
    ${GetParameters} $1
    ClearErrors
    ExecShell "runas" "$EXEPATH" "/AllUsers /LinkChosen $1"
    ${If} ${Errors}
      MessageBox MB_OK|MB_ICONEXCLAMATION "Installing for anyone needs administrator access. Allow it, or choose to install just for you."
      Abort ; stay on this page
    ${EndIf}
    Quit
  ${EndIf}
FunctionEnd

; Restarted elevated from the page above: the choice is made, so the template's page is skipped.
Function LinkSkipChosenMode
  ${GetParameters} $1
  ClearErrors
  ${GetOptions} $1 "/LinkChosen" $2
  ${IfNot} ${Errors}
    Abort
  ${EndIf}
FunctionEnd
!define MULTIUSER_PAGE_CUSTOMFUNCTION_PRE LinkSkipChosenMode

Page custom LinkModePagePre LinkModePageLeave

; The uninstaller starts as the user too. Removing an install for anyone (outside the user's own folder)
; needs administrator access, so it starts itself again elevated, once, before anything is removed.
Function un.LinkElevatePre
  !insertmacro LINK_IS_ADMIN $0
  ${If} $0 == "Admin"
    Abort
  ${EndIf}
  SetShellVarContext current
  StrLen $1 "$LOCALAPPDATA"
  StrCpy $2 "$INSTDIR" $1
  ${If} $2 == "$LOCALAPPDATA"
    Abort ; installed just for this user
  ${EndIf}
  ${un.GetParameters} $1
  ClearErrors
  ExecShell "runas" "$EXEPATH" "$1 _?=$INSTDIR"
  ${If} ${Errors}
    MessageBox MB_OK|MB_ICONSTOP "Link was installed for anyone using this computer, so removing it needs administrator access."
  ${EndIf}
  Quit
FunctionEnd

UninstPage custom un.LinkElevatePre


!macro NSIS_HOOK_POSTINSTALL
  ; Admin-only steps need an all-users install. A per-user install lives in the user's own folder, and a
  ; SYSTEM service or system-wide component must never run files a normal user can replace.
  StrCmp $MultiUser.InstallMode "AllUsers" 0 admin_steps_done
  IfFileExists "$PROGRAMFILES32\WinFsp\bin\winfsp-x64.dll" winfsp_present 0
    FindFirst $0 $1 "$INSTDIR\vendor\winfsp\*.msi"
    StrCmp $1 "" winfsp_done 0
      nsExec::ExecToLog 'msiexec /i "$INSTDIR\vendor\winfsp\$1" /qn /norestart'
    winfsp_done:
    FindClose $0
  winfsp_present:

  IfFileExists "$SYSDIR\drivers\ViGEmBus.sys" vigembus_present 0
    IfFileExists "$INSTDIR\vendor\vigembus\ViGEmBus_Setup.exe" 0 vigembus_present
      nsExec::ExecToLog '"$INSTDIR\vendor\vigembus\ViGEmBus_Setup.exe" /quiet /norestart'
  vigembus_present:

  IfFileExists "$INSTDIR\vendor\vdd\MttVDD.inf" 0 vdd_done
    nsExec::ExecToLog 'pnputil /add-driver "$INSTDIR\vendor\vdd\MttVDD.inf"'
    ; The driver reads its monitor sizes from C:\VirtualDisplayDriver. Any user may create a folder at C:\,
    ; and the display service writes there as SYSTEM, so the folder is never trusted as found: a junction or
    ; link someone put in its place is removed (rmdir removes the link itself, never its target, and leaves a
    ; real folder that has files in it), then the folder is made again if needed, owned by Administrators and
    ; limited to SYSTEM and Administrators (full) and Users (read), replacing what it inherited from C:\.
    ; /L acts on a link itself rather than its target. The installer no longer copies anything into it: the
    ; service checks the folder again before each write and copies the packaged settings itself (an existing
    ; settings file, the user's, is kept).
    nsExec::ExecToLog 'cmd /c rmdir "C:\VirtualDisplayDriver"'
    CreateDirectory "C:\VirtualDisplayDriver"
    nsExec::ExecToLog 'icacls "C:\VirtualDisplayDriver" /L /setowner *S-1-5-32-544 /T /C'
    nsExec::ExecToLog 'icacls "C:\VirtualDisplayDriver" /L /inheritance:r /grant:r *S-1-5-18:(OI)(CI)F *S-1-5-32-544:(OI)(CI)F *S-1-5-32-545:(OI)(CI)RX /T /C'
    nsExec::ExecToLog 'sc create LinkDisplayHelper binPath= "\"$INSTDIR\${MAINBINARYNAME}.exe\" --display-service" start= auto DisplayName= "Link display helper"'
    nsExec::ExecToLog 'sc config LinkDisplayHelper binPath= "\"$INSTDIR\${MAINBINARYNAME}.exe\" --display-service" start= auto'
    nsExec::ExecToLog 'sc start LinkDisplayHelper'
  vdd_done:

  StrCpy $2 "$SYSDIR\regsvr32.exe"
  IfFileExists "$WINDIR\Sysnative\regsvr32.exe" 0 +2
    StrCpy $2 "$WINDIR\Sysnative\regsvr32.exe"
  ReadRegStr $3 HKLM "SOFTWARE\Microsoft\Windows NT\CurrentVersion" "CurrentBuildNumber"
  IntCmp $3 22000 vcam_modern vcam_classic vcam_modern
  vcam_modern:
    IfFileExists "$INSTDIR\vendor\link-vcam\link-vcam-mf.dll" 0 vcam_classic
      nsExec::ExecToLog '"$2" /s "$INSTDIR\vendor\link-vcam\link-vcam-mf.dll"'
      IfFileExists "$INSTDIR\vendor\softcam\softcam.dll" 0 softcam_done
        nsExec::ExecToLog '"$2" /u /s "$INSTDIR\vendor\softcam\softcam.dll"'
      Goto softcam_done
  vcam_classic:
  IfFileExists "$INSTDIR\vendor\softcam\softcam.dll" 0 softcam_done
    nsExec::ExecToLog '"$2" /s "$INSTDIR\vendor\softcam\softcam.dll"'
  softcam_done:
  ; Remove entries left under the camera's former names ("DirectShow Softcam" and "Phone Camera").
  nsExec::ExecToLog 'reg delete "HKCR\CLSID\{860BB310-5D01-11D0-BD3B-00A0C911CE86}\Instance\DirectShow Softcam" /f'
  nsExec::ExecToLog 'reg delete "HKCR\CLSID\{860BB310-5D01-11D0-BD3B-00A0C911CE86}\Instance\Phone Camera" /f'

  admin_steps_done:

  ; The firewall rule only needs the installer to be elevated (an administrator choosing "just me" still is).
  StrCmp $MultiUser.Privileges "Admin" 0 firewall_done
  ; Clear rules Windows created from firewall prompts, including Block rules, which win over Allow.
  nsExec::ExecToLog 'netsh advfirewall firewall delete rule name=all program="$INSTDIR\${MAINBINARYNAME}.exe"'
  nsExec::ExecToLog 'netsh advfirewall firewall add rule name="Link" dir=in action=allow program="$INSTDIR\${MAINBINARYNAME}.exe" profile=any enable=yes'
  firewall_done:
!macroend

; Windows' camera service keeps a camera component loaded while an app uses it, which would block
; replacing or deleting the file; it restarts by itself the next time a camera app needs it.
!macro NSIS_HOOK_PREINSTALL
  nsExec::ExecToLog 'net stop FrameServer /y'
  ; The service runs this executable, which would otherwise be locked during an update.
  nsExec::ExecToLog 'sc stop LinkDisplayHelper'
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  nsExec::ExecToLog 'net stop FrameServer /y'
  nsExec::ExecToLog 'sc stop LinkDisplayHelper'
  nsExec::ExecToLog 'sc delete LinkDisplayHelper'
  StrCpy $2 "$SYSDIR\regsvr32.exe"
  IfFileExists "$WINDIR\Sysnative\regsvr32.exe" 0 +2
    StrCpy $2 "$WINDIR\Sysnative\regsvr32.exe"
  IfFileExists "$INSTDIR\vendor\link-vcam\link-vcam-mf.dll" 0 vcam_unreg_done
    nsExec::ExecToLog '"$2" /u /s "$INSTDIR\vendor\link-vcam\link-vcam-mf.dll"'
  vcam_unreg_done:
  IfFileExists "$INSTDIR\vendor\softcam\softcam.dll" 0 softcam_unreg_done
    nsExec::ExecToLog '"$2" /u /s "$INSTDIR\vendor\softcam\softcam.dll"'
  softcam_unreg_done:
  nsExec::ExecToLog 'netsh advfirewall firewall delete rule name=all program="$INSTDIR\${MAINBINARYNAME}.exe"'
!macroend
