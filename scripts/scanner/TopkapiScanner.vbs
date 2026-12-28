' Runs the document scanner without a window and starts it again 30 seconds after it stops.
' Ends at once while the scanner-off marker exists (setup-office-pc.ps1 -Scanner On removes it).
' The running scanner keeps scanner.log open, so a second copy cannot open it and never starts a second scanner.
Const MAX_LOG_BYTES = 5000000
Set shell = CreateObject("WScript.Shell")
Set files = CreateObject("Scripting.FileSystemObject")
folder = files.GetParentFolderName(WScript.ScriptFullName)
stateFolder = shell.ExpandEnvironmentStrings("%USERPROFILE%") & "\.uluslarasiofis-scanner"
logFile = stateFolder & "\scanner.log"
If Not files.FolderExists(stateFolder) Then files.CreateFolder stateFolder
shell.CurrentDirectory = files.GetParentFolderName(files.GetParentFolderName(folder))
Do Until files.FileExists(stateFolder & "\scanner-off")
    TrimLog
    shell.Run "cmd /c scripts\scanner\run-scanner.bat < NUL >> " & Chr(34) & logFile & Chr(34) & " 2>&1", 0, True
    WScript.Sleep 30000
Loop

' Keeps one older log; a log that is in use stays as it is.
Sub TrimLog
    If Not files.FileExists(logFile) Then Exit Sub
    On Error Resume Next
    If files.GetFile(logFile).Size > MAX_LOG_BYTES Then
        files.CopyFile logFile, logFile & ".old", True
        If Err.Number = 0 Then files.DeleteFile logFile
    End If
End Sub
