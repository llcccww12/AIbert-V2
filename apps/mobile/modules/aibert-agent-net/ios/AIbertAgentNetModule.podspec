Pod::Spec.new do |s|
  s.name = 'AIbertAgentNetModule'
  s.version = '0.1.0'
  s.summary = 'AIbert Agent-Net native bridge.'
  s.homepage = 'https://github.com/llcccww12/AIbert-V2'
  s.license = { :type => 'Apache-2.0', :file => '../../../../../LICENSE' }
  s.author = 'AIbert'
  s.source = { :git => 'https://github.com/llcccww12/AIbert-V2.git' }
  s.platforms = { :ios => '16.4' }
  s.swift_version = '5.9'
  s.static_framework = true
  s.source_files = '**/*.{h,m,swift}'
  s.dependency 'ExpoModulesCore'
  s.dependency 'AIbertAgentNetNative', '= 0.1.0'
end
