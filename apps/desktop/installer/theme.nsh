!include "${__FILEDIR__}design-tokens.nsh"

Var InstallerTheme
Var InstallerBgArgb
Var InstallerBgColorref
Var InstallerTextColorref
Var InstallerPrimary
Var InstallerPrimaryHover
Var InstallerPrimaryPressed
Var InstallerControlHover
Var InstallerControlPressed
Var InstallerTrack
Var InstallerButtonText
Var InstallerBorder

; SetCtlColors accepts only compile-time colors; choose between the two native palettes.
!macro InstallerControlColors HANDLE
    ${If} $InstallerTheme == "dark"
        SetCtlColors ${HANDLE} ${DELTA_INSTALLER_DARK_COLOR_TEXT_HEX} ${DELTA_INSTALLER_DARK_COLOR_BACKGROUND_HEX}
    ${Else}
        SetCtlColors ${HANDLE} ${DELTA_INSTALLER_LIGHT_COLOR_TEXT_HEX} ${DELTA_INSTALLER_LIGHT_COLOR_BACKGROUND_HEX}
    ${EndIf}
!macroend

Function InstallerResolveTheme
    ${If} $InstallerTheme == "auto"
        ClearErrors
        ReadRegDWORD $0 HKCU "Software\Microsoft\Windows\CurrentVersion\Themes\Personalize" "AppsUseLightTheme"
        ${If} ${Errors}
            StrCpy $0 1
        ${EndIf}
        ${If} $0 == 0
            StrCpy $InstallerTheme "dark"
        ${Else}
            StrCpy $InstallerTheme "light"
        ${EndIf}
    ${EndIf}
    ${If} $InstallerTheme == "dark"
        StrCpy $InstallerBgArgb ${DELTA_INSTALLER_DARK_COLOR_BACKGROUND_ARGB}
        StrCpy $InstallerBgColorref ${DELTA_INSTALLER_DARK_COLOR_BACKGROUND_COLORREF}
        StrCpy $InstallerTextColorref ${DELTA_INSTALLER_DARK_COLOR_TEXT_COLORREF}
        StrCpy $InstallerPrimary ${DELTA_INSTALLER_DARK_COLOR_PRIMARY_ARGB}
        StrCpy $InstallerPrimaryHover ${DELTA_INSTALLER_DARK_COLOR_PRIMARY_HOVER_ARGB}
        StrCpy $InstallerPrimaryPressed ${DELTA_INSTALLER_DARK_COLOR_PRIMARY_PRESSED_ARGB}
        StrCpy $InstallerControlHover ${DELTA_INSTALLER_DARK_COLOR_CONTROL_HOVER_ARGB}
        StrCpy $InstallerControlPressed ${DELTA_INSTALLER_DARK_COLOR_CONTROL_PRESSED_ARGB}
        StrCpy $InstallerTrack ${DELTA_INSTALLER_DARK_COLOR_TRACK_ARGB}
        StrCpy $InstallerButtonText ${DELTA_INSTALLER_DARK_COLOR_BUTTON_TEXT_COLORREF}
        StrCpy $InstallerBorder ${DELTA_INSTALLER_DARK_COLOR_BORDER_ARGB}
    ${Else}
        StrCpy $InstallerBgArgb ${DELTA_INSTALLER_LIGHT_COLOR_BACKGROUND_ARGB}
        StrCpy $InstallerBgColorref ${DELTA_INSTALLER_LIGHT_COLOR_BACKGROUND_COLORREF}
        StrCpy $InstallerTextColorref ${DELTA_INSTALLER_LIGHT_COLOR_TEXT_COLORREF}
        StrCpy $InstallerPrimary ${DELTA_INSTALLER_LIGHT_COLOR_PRIMARY_ARGB}
        StrCpy $InstallerPrimaryHover ${DELTA_INSTALLER_LIGHT_COLOR_PRIMARY_HOVER_ARGB}
        StrCpy $InstallerPrimaryPressed ${DELTA_INSTALLER_LIGHT_COLOR_PRIMARY_PRESSED_ARGB}
        StrCpy $InstallerControlHover ${DELTA_INSTALLER_LIGHT_COLOR_CONTROL_HOVER_ARGB}
        StrCpy $InstallerControlPressed ${DELTA_INSTALLER_LIGHT_COLOR_CONTROL_PRESSED_ARGB}
        StrCpy $InstallerTrack ${DELTA_INSTALLER_LIGHT_COLOR_TRACK_ARGB}
        StrCpy $InstallerButtonText ${DELTA_INSTALLER_LIGHT_COLOR_BUTTON_TEXT_COLORREF}
        StrCpy $InstallerBorder ${DELTA_INSTALLER_LIGHT_COLOR_BORDER_ARGB}
    ${EndIf}
FunctionEnd
